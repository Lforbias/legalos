#!/usr/bin/env bash
# Backup do LegalOS rodando em Docker: banco (pg_dump) + documentos (volume do app), criptografado, com checksum e retenção.
# Uso (como root, no servidor):  /opt/legalos/scripts/server/backup-docker.sh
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
RETENTION="$(dirname "$0")/backup-retention.sh"
export BACKUP_KEEP_DAYS="$KEEP" BACKUP_KEEP_RECENT_DAYS="$(env_get BACKUP_KEEP_RECENT_DAYS)" BACKUP_KEEP_WEEKS="$(env_get BACKUP_KEEP_WEEKS)"
[ -n "$BACKUP_KEEP_RECENT_DAYS" ] || unset BACKUP_KEEP_RECENT_DAYS; [ -n "$BACKUP_KEEP_WEEKS" ] || unset BACKUP_KEEP_WEEKS

# Espaço em disco: o backup grava os arquivos em texto puro e os criptografados na pasta temporária (~2,2x o tamanho do último conjunto, mínimo 1,5 GB).
# Se faltar, aplica a retenção (só remove o que já passou da regra) e confere de novo; se ainda faltar, para ANTES de mexer em qualquer coisa.
last_kb() { local l; l="$(ls -1 "$DIR"/legalos-*.dump.enc 2>/dev/null | sort | tail -1 || true)"; [ -n "$l" ] || { echo 0; return; }; du -ck "${l%.dump.enc}".* | tail -1 | cut -f1; }
avail_kb() { df -Pk "$DIR" | awk 'NR==2 {print $4}'; }
NEED_KB=$(( $(last_kb) * 22 / 10 )); [ "$NEED_KB" -ge 1572864 ] || NEED_KB=1572864
if [ "$(avail_kb)" -lt "$NEED_KB" ]; then
  log "pouco espaço em $DIR ($(( $(avail_kb) / 1024 )) MB livres; preciso de ~$(( NEED_KB / 1024 )) MB): aplicando a retenção antes do backup"
  "$RETENTION" "$DIR" | tail -1 | while read -r l; do log "$l"; done
  [ "$(avail_kb)" -ge "$NEED_KB" ] || die "disco cheio: $(( $(avail_kb) / 1024 )) MB livres em $DIR e o backup precisa de ~$(( NEED_KB / 1024 )) MB. Libere espaço (ex.: docker system prune, backups antigos) e publique de novo; nada foi alterado."
fi

STAMP="$(date -u +%Y%m%d-%H%M%S)"
[ ! -e "$DIR/legalos-$STAMP.sha256" ] || die "já existe backup com este horário; aguarde um segundo"
TMP="$(mktemp -d "$DIR/.backup-XXXXXX")"; OUT="$TMP/legalos-$STAMP"
trap 'rm -rf "$TMP"' EXIT

log "banco → $OUT.dump.enc"
compose exec -T db pg_dump -U legalos --format=custom --no-owner legalos > "$OUT.dump"
[ -s "$OUT.dump" ] || die "pg_dump gerou arquivo vazio"
log "documentos → $OUT.files.tar.gz.enc"
compose exec -T app tar czf - -C /data storage > "$OUT.files.tar.gz"
[ -s "$OUT.files.tar.gz" ] || die "tar dos documentos gerou arquivo vazio"

export BACKUP_PASSPHRASE="$PASS"
for f in "$OUT.dump" "$OUT.files.tar.gz"; do
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -in "$f" -out "$f.enc"
done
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
"$RETENTION" "$DIR" | tail -1 | while read -r l; do log "$l"; done
