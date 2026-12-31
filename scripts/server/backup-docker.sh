#!/usr/bin/env bash
# Backup do LegalOS rodando em Docker: banco (pg_dump) + documentos (volume do app), criptografado, com checksum e retenção.
# Uso (como root, no servidor):  /opt/legalos/scripts/server/backup-docker.sh
#   --so-banco: usado na publicação. Guarda só o banco (dezenas de MB) em $BACKUP_DIR/pre-deploy, os 3 últimos.
#   Publicar não mexe nos documentos; o backup completo continua sendo o diário do cron.
# Lê do .env.production: BACKUP_PASSPHRASE (OBRIGATÓRIA), BACKUP_DIR (padrão /var/backups/legalos), BACKUP_KEEP_DAYS (14 dias, 1 por dia),
# BACKUP_KEEP_RECENT_DAYS (3: guarda todos) e BACKUP_KEEP_WEEKS (8: 1 por semana) — veja backup-retention.sh,
# BACKUP_RCLONE_REMOTE (opcional, ex.: gdrive:legalos-backups; veja backup-offsite-rclone.sh), BACKUP_OFFSITE (opcional, destino rsync por SSH, ex.: usuario@outro-servidor:/backups/legalos).
set -euo pipefail
source "$(dirname "$0")/lib.sh"
umask 077
PASS="$(env_get BACKUP_PASSPHRASE)"; [ -n "$PASS" ] || die "defina BACKUP_PASSPHRASE no $ENV_FILE (o backup contém dados sigilosos e só é gravado criptografado)."
DIR="$(env_get BACKUP_DIR)"; DIR="${DIR:-/var/backups/legalos}"
KEEP="$(env_get BACKUP_KEEP_DAYS)"; KEEP="${KEEP:-14}"
[[ "$KEEP" =~ ^[0-9]+$ ]] && [ "$KEEP" -ge 1 ] && [ "$KEEP" -le 3650 ] || die "BACKUP_KEEP_DAYS deve ser um número de 1 a 3650."
OFFSITE="$(env_get BACKUP_OFFSITE)"
mkdir -p "$DIR"
# Impede dois dumps simultâneos e só publica o manifesto quando o conjunto está completo.
exec 9>"$DIR/.backup.lock"
flock -n 9 || die "outro backup está em execução"
if [ "${1:-}" = "--so-banco" ]; then
  PRE="$DIR/pre-deploy"; mkdir -p "$PRE"
  OUT="$PRE/legalos-predeploy-$(date -u +%Y%m%d-%H%M%S).dump.enc"
  export BACKUP_PASSPHRASE="$PASS"
  log "banco → $OUT"
  compose exec -T db pg_dump -U legalos --format=custom --no-owner legalos | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -out "$OUT.part" || { rm -f "$OUT.part"; die "falha no dump do banco"; }
  [ "$(wc -c < "$OUT.part")" -gt 32 ] || { rm -f "$OUT.part"; die "pg_dump gerou arquivo vazio"; }
  mv "$OUT.part" "$OUT"
  ls -1 "$PRE"/legalos-predeploy-*.dump.enc | sort -r | tail -n +4 | xargs -r rm -f
  log "cópia do banco antes da publicação concluída"
  exit 0
fi
RETENTION="$(dirname "$0")/backup-retention.sh"
export BACKUP_KEEP_DAYS="$KEEP" BACKUP_KEEP_RECENT_DAYS="$(env_get BACKUP_KEEP_RECENT_DAYS)" BACKUP_KEEP_WEEKS="$(env_get BACKUP_KEEP_WEEKS)"
[ -n "$BACKUP_KEEP_RECENT_DAYS" ] || unset BACKUP_KEEP_RECENT_DAYS; [ -n "$BACKUP_KEEP_WEEKS" ] || unset BACKUP_KEEP_WEEKS

# Espaço em disco: o backup é cifrado direto na pasta, sem cópia em texto puro (~1,2x o último conjunto, mínimo 1 GB), e tem de sobrar uma reserva
# para o site continuar gravando (BACKUP_RESERVE_MB, padrão 1536). Se faltar, aplica a retenção; ela só vai além das regras de idade com cópia
# externa conferida (veja backup-retention.sh). Se ainda faltar, para ANTES de mexer em qualquer coisa.
last_kb() { local l; l="$(ls -1 "$DIR"/legalos-*.dump.enc 2>/dev/null | sort | tail -1 || true)"; [ -n "$l" ] || { echo 0; return; }; du -ck "${l%.dump.enc}".* | tail -1 | cut -f1; }
avail_kb() { df -Pk "$DIR" | awk 'NR==2 {print $4}'; }
RESERVE_MB="$(env_get BACKUP_RESERVE_MB)"; RESERVE_MB="${RESERVE_MB:-1536}"
[[ "$RESERVE_MB" =~ ^[0-9]+$ ]] || die "BACKUP_RESERVE_MB deve ser um número."
NEED_KB=$(( $(last_kb) * 12 / 10 )); [ "$NEED_KB" -ge 1048576 ] || NEED_KB=1048576
NEED_KB=$(( NEED_KB + RESERVE_MB * 1024 ))
BACKUP_RCLONE_REMOTE="$(env_get BACKUP_RCLONE_REMOTE)"; export BACKUP_RCLONE_REMOTE
prune() { BACKUP_NEED_FREE_KB="$NEED_KB" "$RETENTION" "$DIR" | grep -E '^(APAGAR|retenção)' | while read -r l; do log "$l"; done; }
if [ "$(avail_kb)" -lt "$NEED_KB" ]; then
  log "pouco espaço em $DIR ($(( $(avail_kb) / 1024 )) MB livres; preciso de ~$(( NEED_KB / 1024 )) MB): aplicando a retenção antes do backup"
  prune
  [ "$(avail_kb)" -ge "$NEED_KB" ] || die "disco cheio: $(( $(avail_kb) / 1024 )) MB livres em $DIR e o backup precisa de ~$(( NEED_KB / 1024 )) MB. Libere espaço (ex.: docker system prune, backups antigos) e publique de novo; nada foi alterado."
fi

STAMP="$(date -u +%Y%m%d-%H%M%S)"
[ ! -e "$DIR/legalos-$STAMP.sha256" ] || die "já existe backup com este horário; aguarde um segundo"
TMP="$(mktemp -d "$DIR/.backup-XXXXXX")"; OUT="$TMP/legalos-$STAMP"
trap 'rm -rf "$TMP"' EXIT

export BACKUP_PASSPHRASE="$PASS"
encrypt() { openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -out "$1"; }
# Entrada vazia cifrada dá 32 bytes: menor ou igual a isso é falha.
has_data() { [ "$(wc -c < "$1")" -gt 32 ]; }
log "banco → $OUT.dump.enc"
compose exec -T db pg_dump -U legalos --format=custom --no-owner legalos | encrypt "$OUT.dump.enc" || die "falha no dump do banco"
has_data "$OUT.dump.enc" || die "pg_dump gerou arquivo vazio"
log "documentos → $OUT.files.tar.gz.enc"
# O app e o robô seguem gravando: o tar sai com 1 quando um arquivo muda durante a leitura, e o resto do pacote está íntegro. Outro código é erro.
compose exec -T app tar czf - -C /data storage | encrypt "$OUT.files.tar.gz.enc" || {
  st=("${PIPESTATUS[@]}")
  [ "${st[0]}" = 1 ] && [ "${st[1]}" = 0 ] || die "falha ao empacotar os documentos (tar ${st[0]}, openssl ${st[1]})"
  # o código 1 também pode vir do próprio "docker compose": só aceita se o pacote abrir até o fim
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$OUT.files.tar.gz.enc" | { tar tzf - >/dev/null && cat >/dev/null; } || die "o pacote dos documentos ficou incompleto"
  log "AVISO: arquivos mudaram durante o backup (normal com capturas em andamento)."
}
has_data "$OUT.files.tar.gz.enc" || die "tar dos documentos gerou arquivo vazio"
( cd "$TMP" && sha256sum "legalos-$STAMP.dump.enc" "legalos-$STAMP.files.tar.gz.enc" > "legalos-$STAMP.sha256" )
mv "$OUT.dump.enc" "$OUT.files.tar.gz.enc" "$DIR/"
mv "$OUT.sha256" "$DIR/"
log "backup local concluído: legalos-$STAMP"

if [ -n "$OFFSITE" ]; then
  log "copiando backup criptografado para fora do servidor"
  # Lista explícita: arquivos temporários em texto puro nunca entram na cópia.
  rsync -a -e "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new" "$DIR/legalos-$STAMP.dump.enc" "$DIR/legalos-$STAMP.files.tar.gz.enc" "$OFFSITE"/ || die "cópia externa falhou; backup local preservado e retenção adiada"
  rsync -a -e "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new" "$DIR/legalos-$STAMP.sha256" "$OFFSITE"/ || die "cópia do manifesto falhou; backup local preservado e retenção adiada"
  log "cópia externa ok"
else
  log "AVISO: BACKUP_OFFSITE não definido; o backup só existe neste servidor."
fi
# Cópia para o Drive (rclone): uma por dia; se falhar, só avisa (o backup local está feito e o deploy não pode parar por isso).
"$(dirname "$0")/backup-offsite-rclone.sh" "$DIR" || log "AVISO: cópia para o Drive falhou; o backup local está preservado."
# Deixa folga para o próximo backup (além das regras, só sai o que já está conferido fora).
prune
