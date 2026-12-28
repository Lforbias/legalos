#!/usr/bin/env bash
# Envia o conjunto de backup mais recente (JÁ criptografado) para um remoto do rclone (ex.: Google Drive), confere
# o que subiu e apaga do remoto o que passou da idade.
# Uso (como root, no servidor):  scripts/server/backup-offsite-rclone.sh [pasta-dos-backups]
# Lê do .env.production: BACKUP_RCLONE_REMOTE (ex.: gdrive:legalos-backups; sem ele não faz nada),
# BACKUP_RCLONE_KEEP_DAYS (45: apaga do remoto o que for mais velho) e BACKUP_RCLONE_MIN_HOURS (20: no máximo um envio a cada 20 h,
# para que os backups feitos a cada deploy não encham o Drive). FORCE=1 ignora o intervalo.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
umask 077
REMOTE="$(env_get BACKUP_RCLONE_REMOTE)"
[ -n "$REMOTE" ] || { log "BACKUP_RCLONE_REMOTE não definido; sem cópia para o Drive."; exit 0; }
command -v rclone >/dev/null || die "rclone não está instalado (apt-get install rclone)."
DIR="${1:-$(env_get BACKUP_DIR)}"; DIR="${DIR:-/var/backups/legalos}"
KEEP="$(env_get BACKUP_RCLONE_KEEP_DAYS)"; KEEP="${KEEP:-45}"
MINH="$(env_get BACKUP_RCLONE_MIN_HOURS)"; MINH="${MINH:-20}"
[[ "$KEEP" =~ ^[0-9]+$ ]] && [ "$KEEP" -ge 7 ] || die "BACKUP_RCLONE_KEEP_DAYS deve ser um número >= 7."
[[ "$MINH" =~ ^[0-9]+$ ]] || die "BACKUP_RCLONE_MIN_HOURS deve ser um número."

MARK="$DIR/.offsite-last"
if [ "${FORCE:-}" != "1" ] && [ -f "$MARK" ] && [ -n "$(find "$MARK" -mmin "-$((MINH * 60))" 2>/dev/null)" ]; then
  log "cópia para o Drive já feita nas últimas ${MINH} h; pulando."; exit 0
fi

LATEST="$(ls -1 "$DIR"/legalos-*.sha256 2>/dev/null | sort | tail -1 || true)"
[ -n "$LATEST" ] || die "nenhum conjunto de backup completo em $DIR."
SET="$(basename "${LATEST%.sha256}")"
log "enviando $SET para $REMOTE"
# Só os arquivos deste conjunto (já criptografados); nada de arquivos temporários em texto puro.
rclone copy "$DIR" "$REMOTE" --include "$SET.*" --retries 3 || die "envio para o Drive falhou"
rclone check "$DIR" "$REMOTE" --include "$SET.*" --one-way || die "o que está no Drive não confere com o servidor; não vou apagar nada"
touch "$MARK"
log "cópia para o Drive conferida: $SET"
rclone delete "$REMOTE" --min-age "${KEEP}d" --include "legalos-*" || log "AVISO: não consegui limpar o que passou de ${KEEP} dias no Drive."
