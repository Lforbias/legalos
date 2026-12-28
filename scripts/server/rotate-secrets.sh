#!/usr/bin/env bash
# Troca segredos do servidor. Uso (como root):  rotate-secrets.sh cron | db | keys | backup-pass
#   cron         novo CRON_SECRET (os agendamentos leem do arquivo; nada mais a fazer)
#   db           nova senha do PostgreSQL (altera no banco, no .env.production e reinicia o app)
#   keys         novas MFA_ENCRYPTION_KEY e CERT_ENCRYPTION_KEY, RE-CIFRANDO os dados (2FA, certificados, acessos e sessões dos
#                tribunais, integrações e arquivos cifrados); para o app e o robô durante a gravação e recria os dois
#   backup-pass  nova BACKUP_PASSPHRASE (vale para os backups NOVOS; os antigos continuam precisando da senha antiga)
# Os valores novos aparecem UMA vez na tela: salve no gerenciador de senhas e NÃO cole no chat.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
umask 077
[ "$(id -u)" = 0 ] || die "rode como root"
what="${1:-}"
cp -p "$ENV_FILE" "$ENV_FILE.bak-$(date +%Y%m%d-%H%M%S)"
setenv() { # setenv CHAVE VALOR  (troca a linha ou acrescenta)
  if grep -qE "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"; fi
}
case "$what" in
  cron)
    n="$(openssl rand -hex 24)"; setenv CRON_SECRET "$n"
    compose up -d app >/dev/null
    log "CRON_SECRET trocado e app reiniciado. Teste: $(dirname "$0")/cron-call.sh webhooks && echo ok"
    echo "NOVO CRON_SECRET (salve): $n" ;;
  db)
    n="$(openssl rand -hex 24)"
    compose exec -T db psql -U legalos -d postgres -c "ALTER USER legalos PASSWORD '$n'" >/dev/null
    setenv POSTGRES_PASSWORD "$n"
    compose up -d app >/dev/null
    log "senha do banco trocada, .env.production atualizado e app reiniciado."
    echo "NOVA POSTGRES_PASSWORD (salve): $n"
    echo "Lembrete: em novos terminais, use  export POSTGRES_PASSWORD=<a nova>  antes de rodar docker compose à mão." ;;
  keys)
    newm="$(openssl rand -base64 32)"; newc="$(openssl rand -base64 32)"
    # as fotos de identidade da assinatura são cifradas no volume de arquivos: a troca precisa dele montado
    app_id="$(compose ps -aq app | head -1)"
    [ -n "$app_id" ] || die "não achei o contêiner do app (suba o app antes de trocar as chaves)"
    vol="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data/storage"}}{{.Name}}{{end}}{{end}}' "$app_id")"
    [ -n "$vol" ] || die "não achei o volume de arquivos do app (/data/storage)"
    robot_on=0; if [ "$(env_get EVOLUTION_PJE_LOGIN_ENABLED)" = 1 ]; then robot_on=1; fi
    run() { compose --profile tools run --rm -T -v "$vol:/data/storage" -e STORAGE_DIR=/data/storage -e NEW_MFA_ENCRYPTION_KEY="$newm" -e NEW_CERT_ENCRYPTION_KEY="$newc" migrate npx tsx scripts/rotate-keys.ts "$@"; }
    # recria (não apenas reinicia): o contêiner só lê o .env.production ao ser criado
    recreate() {
      compose up -d --no-build --force-recreate app
      if [ "$robot_on" = 1 ]; then compose --profile robot up -d --no-build --force-recreate robot; fi
    }
    log "simulação (não grava)"; run </dev/null
    # as chaves novas vão para o disco ANTES de gravar: se a conexão cair no meio, elas não se perdem
    # o nome começa como o do .env: a publicação não apaga (.env.*)
    keyfile="$ENV_FILE.chaves-novas-$(date +%Y%m%d-%H%M%S)"
    printf 'MFA_ENCRYPTION_KEY=%s\nCERT_ENCRYPTION_KEY=%s\n' "$newm" "$newc" > "$keyfile"
    chmod 600 "$keyfile"
    out="$keyfile.log"
    check="docker compose --profile tools run --rm -v $vol:/data/storage -e STORAGE_DIR=/data/storage migrate npx tsx scripts/check-keys.ts"
    log "chaves novas guardadas em $keyfile (só root lê); saída da troca em $out"
    log "parando o app e o robô para gravar (ninguém pode salvar segredo no meio da troca)"
    # daqui até o fim, queda do SSH não interrompe a troca
    trap '' HUP PIPE
    trap 'set +e; recreate >>"$out" 2>&1; cat "$out"; log "a troca NÃO terminou; app e robô religados com o .env.production atual. CONFIRA (em $APP_DIR): $check"; log "se acusar falha, o banco já está com as chaves novas: copie-as de $keyfile para $ENV_FILE e recrie o app e o robô"' EXIT
    compose --profile robot stop app robot >>"$out" 2>&1
    run --apply </dev/null >>"$out" 2>&1
    setenv MFA_ENCRYPTION_KEY "$newm"; setenv CERT_ENCRYPTION_KEY "$newc"
    recreate >>"$out" 2>&1
    trap - EXIT
    cat "$out" || true
    log "chaves trocadas, dados re-cifrados, app e robô recriados." || true
    echo "NOVA MFA_ENCRYPTION_KEY (salve): $newm" || true; echo "NOVA CERT_ENCRYPTION_KEY (salve): $newc" || true
    log "confira (em $APP_DIR): $check ; entre no sistema e teste um acesso a tribunal" || true
    log "só depois de salvar as chaves no gerenciador de senhas e conferir: rm $keyfile $out" || true ;;
  backup-pass)
    n="$(openssl rand -hex 24)"; setenv BACKUP_PASSPHRASE "$n"
    log "BACKUP_PASSPHRASE trocada. Rode agora um backup e a verificação: $(dirname "$0")/backup-docker.sh && $(dirname "$0")/verify-backup-docker.sh"
    echo "NOVA BACKUP_PASSPHRASE (salve): $n"
    echo "Os backups ANTERIORES continuam exigindo a senha antiga; guarde-a enquanto eles existirem." ;;
  *) die "uso: rotate-secrets.sh cron | db | keys | backup-pass" ;;
esac
echo "Cópia do .env anterior: $(ls -1t "$ENV_FILE".bak-* | head -1)  (contém os segredos ANTIGOS: apague depois de confirmar que tudo funciona: rm <arquivo>)"
