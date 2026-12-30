#!/usr/bin/env bash
# Retenção dos backups locais do LegalOS, por quantidade em vez de só por idade (cada publicação gera um backup).
# Regra (a data vem do nome do arquivo, legalos-AAAAMMDD-HHMMSS; contada em dias de calendário UTC):
#   • últimos BACKUP_KEEP_RECENT_DAYS dias (padrão 3): guarda TODOS;
#   • até BACKUP_KEEP_DAYS dias (padrão 14): guarda o ÚLTIMO de cada dia;
#   • até BACKUP_KEEP_WEEKS semanas (padrão 8): guarda o ÚLTIMO de cada semana (segunda a domingo);
#   • o mais recente de todos nunca é apagado.
# Uso: backup-retention.sh [--dry-run] [PASTA]   (padrão: BACKUP_DIR ou /var/backups/legalos)
# Falta de espaço: com BACKUP_NEED_FREE_KB (kB livres desejados) e BACKUP_RCLONE_REMOTE, se depois das regras ainda faltar espaço, apaga do mais antigo
# para o mais novo SÓ os conjuntos que o rclone confere, na hora, estarem inteiros no remoto. Sem cópia conferida nada é apagado; o mais recente nunca.
# Só mexe em arquivos legalos-<carimbo>.{dump.enc,files.tar.gz.enc,sha256}. Para teste: BACKUP_TODAY=AAAAMMDD.
set -euo pipefail
DRY=0; if [ "${1:-}" = "--dry-run" ]; then DRY=1; shift; fi
DIR="${1:-${BACKUP_DIR:-/var/backups/legalos}}"
RECENT="${BACKUP_KEEP_RECENT_DAYS:-3}"; DAILY="${BACKUP_KEEP_DAYS:-14}"; WEEKS="${BACKUP_KEEP_WEEKS:-8}"
for v in "$RECENT" "$DAILY" "$WEEKS"; do [[ "$v" =~ ^[0-9]+$ ]] || { echo "retenção: os limites devem ser números" >&2; exit 2; }; done
[ -d "$DIR" ] || { echo "retenção: a pasta $DIR não existe" >&2; exit 2; }

# dias desde 1970-01-01 para AAAAMMDD (algoritmo civil; não depende de GNU date)
days() {
  local y m d era yoe mp doy doe
  y=$((10#${1:0:4})); m=$((10#${1:4:2})); d=$((10#${1:6:2}))
  if (( m <= 2 )); then y=$((y - 1)); fi
  era=$(( (y >= 0 ? y : y - 399) / 400 )); yoe=$(( y - era * 400 ))
  mp=$(( (m + 9) % 12 ))
  doy=$(( (153 * mp + 2) / 5 + d - 1 ))
  doe=$(( yoe * 365 + yoe / 4 - yoe / 100 + doy ))
  echo $(( era * 146097 + doe - 719468 ))
}
TODAY="${BACKUP_TODAY:-$(date -u +%Y%m%d)}"; TD="$(days "$TODAY")"

# carimbos únicos, do mais novo para o mais antigo (sem mapfile/arrays associativos: roda também no bash 3.2 do macOS)
STAMPS="$(find "$DIR" -maxdepth 1 -type f -name 'legalos-????????-??????.*' | sed -E 's#.*/legalos-([0-9]{8}-[0-9]{6})\..*#\1#' | sort -ru)"
SEEN_DAYS=" "; SEEN_WEEKS=" "
KEPT=0; DROPPED=0; FIRST=1
for s in $STAMPS; do
  day="${s:0:8}"; dd="$(days "$day")"; age=$(( TD - dd )); week=$(( (dd + 3) / 7 )); keep=0
  if [ "$FIRST" = 1 ]; then keep=1
  elif (( age <= RECENT )); then keep=1
  elif (( age <= DAILY )); then case "$SEEN_DAYS" in *" $day "*) ;; *) keep=1 ;; esac
  elif (( age <= WEEKS * 7 )); then case "$SEEN_WEEKS" in *" $week "*) ;; *) keep=1 ;; esac
  fi
  FIRST=0
  # varrendo do mais novo para o mais antigo, o primeiro carimbo visto de um dia/semana é o último dele
  if (( age <= DAILY )); then SEEN_DAYS="$SEEN_DAYS$day "; fi
  SEEN_WEEKS="$SEEN_WEEKS$week "
  if [ "$keep" = 1 ]; then KEPT=$((KEPT + 1)); echo "MANTER   legalos-$s"
  else
    DROPPED=$((DROPPED + 1)); echo "APAGAR   legalos-$s"
    if [ "$DRY" != 1 ]; then rm -f -- "$DIR/legalos-$s.dump.enc" "$DIR/legalos-$s.files.tar.gz.enc" "$DIR/legalos-$s.sha256"; fi
  fi
done
NEED="${BACKUP_NEED_FREE_KB:-0}"; REMOTE="${BACKUP_RCLONE_REMOTE:-}"
if [ "$NEED" -gt 0 ] && [ -n "$REMOTE" ] && [ "$DRY" != 1 ] && command -v rclone >/dev/null 2>&1; then
  NEWEST=""; OLDEST_FIRST=""
  # "o mais recente" aqui é o último conjunto COMPLETO: sobra de um backup interrompido não conta
  for s in $STAMPS; do
    if [ -z "$NEWEST" ] && [ -f "$DIR/legalos-$s.dump.enc" ] && [ -f "$DIR/legalos-$s.files.tar.gz.enc" ] && [ -f "$DIR/legalos-$s.sha256" ]; then NEWEST="$s"; fi
    OLDEST_FIRST="$s $OLDEST_FIRST"
  done
  for s in $OLDEST_FIRST; do
    [ "$(df -Pk "$DIR" | awk 'NR==2 {print $4}')" -lt "$NEED" ] || break
    [ "$s" != "$NEWEST" ] || continue
    f="$DIR/legalos-$s"
    [ -f "$f.dump.enc" ] && [ -f "$f.files.tar.gz.enc" ] && [ -f "$f.sha256" ] || continue
    rclone check "$DIR" "$REMOTE" --include "legalos-$s.*" --one-way >/dev/null 2>&1 || continue
    rm -f -- "$f.dump.enc" "$f.files.tar.gz.enc" "$f.sha256"
    KEPT=$((KEPT - 1)); DROPPED=$((DROPPED + 1)); echo "APAGAR   legalos-$s (sem espaço; cópia externa conferida)"
  done
fi
echo "retenção: mantidos=$KEPT apagados=$DROPPED$([ "$DRY" = 1 ] && echo ' (simulação, nada foi apagado)')"
