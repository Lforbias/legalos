#!/usr/bin/env bash
# RESTAURA um backup no servidor Docker. DESTRUTIVO: apaga o banco atual e os documentos atuais.
# Uso: restore-docker.sh <prefixo> --yes     (ex.: restore-docker.sh legalos-20261020-030001 --yes)
set -euo pipefail
source "$(dirname "$0")/lib.sh"
umask 077
P="${1:-}"; [ -n "$P" ] && [ "${2:-}" = "--yes" ] || die "uso: restore-docker.sh <prefixo> --yes   (DESTRUTIVO)"
PASS="$(env_get BACKUP_PASSPHRASE)"; [ -n "$PASS" ] || die "BACKUP_PASSPHRASE ausente no $ENV_FILE"
DIR="$(env_get BACKUP_DIR)"; DIR="${DIR:-/var/backups/legalos}"
( cd "$DIR" && sha256sum -c "$P.sha256" ) || die "checksum NÃO confere; recusando restaurar"
export BACKUP_PASSPHRASE="$PASS"
# Tudo em fluxo, sem cópia decifrada no disco. Os dois arquivos são conferidos ANTES de parar o app ou apagar qualquer coisa.
decrypt() { openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$1"; }
decrypt "$DIR/$P.dump.enc" >/dev/null || die "não consegui descriptografar o banco (passphrase errada?); nada foi alterado"
decrypt "$DIR/$P.files.tar.gz.enc" | { tar tzf - >/dev/null && cat >/dev/null; } || die "documentos do backup ilegíveis; nada foi alterado"
# o robô também grava no volume dos documentos
log "parando o app e o robô"; compose --profile robot stop app robot
log "recriando o banco"
compose exec -T db psql -U legalos -d postgres -c "DROP DATABASE IF EXISTS legalos WITH (FORCE)" -c "CREATE DATABASE legalos OWNER legalos"
decrypt "$DIR/$P.dump.enc" | compose exec -T db sh -c 'pg_restore -U legalos --no-owner -d legalos; s=$?; cat >/dev/null; exit $s'
log "restaurando documentos"
decrypt "$DIR/$P.files.tar.gz.enc" | compose run --rm --no-deps -T --user root --entrypoint sh app -c 'rm -rf /data/storage/* && tar xzf - -C /data && cat >/dev/null && chown -R legalos:legalos /data/storage'
log "subindo o app"; compose up -d app
if [ "$(env_get EVOLUTION_PJE_LOGIN_ENABLED)" = 1 ]; then log "subindo o robô"; compose --profile robot up -d robot; fi
log "restauração concluída. Confira: curl -s http://127.0.0.1:3000/api/ready"
