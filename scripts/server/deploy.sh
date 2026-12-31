#!/usr/bin/env bash
# Publica uma versão do LegalOS no servidor (roda como root; chamado por deploy-entry.sh ou à mão).
# Uso:  deploy.sh <pacote.tar.gz> <sha>
# Passos: trava contra duas publicações ao mesmo tempo → backup criptografado → guarda cópia da versão atual (para voltar)
#         → troca o código → build → migração → sobe o app → confere /api/ready → atualiza o agendador.
# Se o app não ficar de pé, volta sozinho para a versão anterior (as migrações já aplicadas NÃO voltam: são só para frente).
set -euo pipefail
# o script troca os próprios arquivos durante a publicação: roda a partir de uma cópia
if [ -z "${DEPLOY_SELF:-}" ]; then
  T="$(mktemp /tmp/legalos-deploy.XXXXXX)"; cp "$0" "$T"
  DEPLOY_SELF=1 DEPLOY_LIBDIR="$(cd "$(dirname "$0")" && pwd)" exec bash "$T" "$@"
fi
source "$DEPLOY_LIBDIR/lib.sh"
TAR="${1:?pacote}"; SHA="${2:?sha}"
REL_DIR="${REL_DIR:-/opt/legalos-releases}"
LOG="/var/log/legalos-deploy.log"
exec > >(tee -a "$LOG") 2>&1
[ "$(id -u)" = 0 ] || die "rode como root"
exec 9>/var/lock/legalos-deploy.lock
flock -n 9 || die "já existe uma publicação em andamento"

# modo rápido: o pacote traz .deploy-meta com os nomes das imagens já construídas no GitHub (e um token que só vale durante a publicação)
FAST=0; APP_IMAGE=""; MIGRATE_IMAGE=""; ROBOT_IMAGE=""
if tar -xzf "$TAR" -O .deploy-meta >/tmp/.dm.$$ 2>/dev/null && [ -s /tmp/.dm.$$ ]; then
  APP_IMAGE="$(grep '^APP_IMAGE=' /tmp/.dm.$$ | cut -d= -f2-)"; MIGRATE_IMAGE="$(grep '^MIGRATE_IMAGE=' /tmp/.dm.$$ | cut -d= -f2-)"
  ROBOT_IMAGE="$(grep '^ROBOT_IMAGE=' /tmp/.dm.$$ | cut -d= -f2-)"
  GHCR_USER="$(grep '^GHCR_USER=' /tmp/.dm.$$ | cut -d= -f2-)"; GHCR_TOKEN="$(grep '^GHCR_TOKEN=' /tmp/.dm.$$ | cut -d= -f2-)"
  [ -n "$APP_IMAGE" ] && [ -n "$MIGRATE_IMAGE" ] && [ -n "$ROBOT_IMAGE" ] && FAST=1
fi
rm -f /tmp/.dm.$$ "$APP_DIR/.deploy-meta"
PREV_IMAGES="$(cat "$APP_DIR/.deployed-image" 2>/dev/null || true)"
PREV_ROBOT_IMAGE="$(printf '%s\n' "$PREV_IMAGES" | sed -n 's/.*ROBOT_IMAGE=\([^ ]*\).*/\1/p')"
PREV_LOGIN_FLAG="$(env_get EVOLUTION_PJE_LOGIN_ENABLED)"

PREV="$(cat "$APP_DIR/.deployed-sha" 2>/dev/null || echo desconhecida)"
log "publicando $SHA (anterior: $PREV)"

# MVP / piloto: recusa publicar com configuração que deixa o produto inseguro ou mudo (antes de tocar em qualquer coisa).
# Para publicar mesmo assim (ex.: servidor de testes), rode com DEPLOY_SKIP_PILOT_CHECK=1.
if [ "${DEPLOY_SKIP_PILOT_CHECK:-}" != 1 ]; then
  MISSING=""
  [ "$(env_get MAIL_DRIVER)" = smtp ] || MISSING="$MISSING MAIL_DRIVER=smtp(convites/senha não chegam)"
  case "$(env_get REGISTRATION_MODE)" in closed|code) ;; *) MISSING="$MISSING REGISTRATION_MODE=closed|code(cadastro aberto)";; esac
  CRON_VAL="$(env_get CRON_SECRET)"; [ "${#CRON_VAL}" -ge 24 ] || MISSING="$MISSING CRON_SECRET(>=24 caracteres)"
  [ "$(env_get MNI_ALLOW_LOCAL_ENDPOINTS)" != 1 ] || MISSING="$MISSING MNI_ALLOW_LOCAL_ENDPOINTS!=1"
  [ -z "$MISSING" ] || die "configuração de produção incompleta em $ENV_FILE:$MISSING. Corrija ou rode com DEPLOY_SKIP_PILOT_CHECK=1."
  [ -n "$(env_get BACKUP_OFFSITE)" ] || log "AVISO: BACKUP_OFFSITE não definido; o backup diário fica só neste servidor."
  [ -n "$(env_get ALERT_WEBHOOK_URL)" ] || log "AVISO: ALERT_WEBHOOK_URL não definido; erros do servidor não geram alerta."
fi

EXCLUDES=(--exclude='.deploy-meta' --exclude='.deployed-image' --exclude='.env' --exclude='.env.*' --exclude='.storage' --exclude='node_modules' --exclude='*.tar.gz' --exclude='*.log' --exclude='docker-compose.override.yml' --exclude='.deployed-sha' --exclude='/_arquivos' --exclude='/_entregas' --exclude='/relatorio.json' --exclude='/ssh-copy-id*' --exclude='/Claude outputs' --exclude='/BACKUP*' --exclude='._*' --exclude='.git')

install_tree() { # $1 = pacote
  local tmp; tmp="$(mktemp -d)"
  tar -xzf "$1" -C "$tmp"
  if command -v rsync >/dev/null 2>&1; then rsync -a --delete "${EXCLUDES[@]}" "$tmp"/ "$APP_DIR"/
  else cp -a "$tmp"/. "$APP_DIR"/; fi
  rm -rf "$tmp"
}
rebuild_and_up() {
  if [ -n "$PREV_IMAGES" ]; then # volta com a imagem anterior, sem reconstruir nada
    ( eval "export $PREV_IMAGES"; compose up -d --no-build app )
    if [ "$(env_get EVOLUTION_PJE_LOGIN_ENABLED)" = "1" ] && [ -n "$PREV_ROBOT_IMAGE" ]; then
      export ROBOT_IMAGE="$PREV_ROBOT_IMAGE"
      compose --profile robot up -d --no-build robot
    else
      compose --profile robot stop robot || true
    fi
  else
    unset APP_IMAGE MIGRATE_IMAGE ROBOT_IMAGE # sem imagem anterior registrada: constrói a versão antiga aqui mesmo
    compose build
    if [ "$(env_get EVOLUTION_PJE_LOGIN_ENABLED)" = "1" ]; then compose --profile robot build robot; fi
    compose up -d app
    if [ "$(env_get EVOLUTION_PJE_LOGIN_ENABLED)" = "1" ]; then compose --profile robot up -d robot; else compose --profile robot stop robot || true; fi
  fi
}
wait_ready() {
  local i
  for i in $(seq 1 45); do
    if curl -fsS --max-time 4 http://127.0.0.1:3000/api/ready >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
# o volume precisa estar montado no robô (sem ele a escrita iria para dentro do contêiner) e o robô ser o dono
robot_storage_ok() {
  compose --profile robot exec -T robot sh -c 'grep -q " /data/storage " /proc/mounts && [ "$(id -u)" = "$(stat -c %u /data/storage)" ] && f="/data/storage/.probe-robot.$$" && : > "$f" && rm -f "$f"' </dev/null
}
set_env_value() {
  local key="$1" value="$2" tmp="$ENV_FILE.tmp.$$"
  awk -v key="$key" -v value="$value" '
    BEGIN { found = 0 }
    index($0, key "=") == 1 {
      if (!found) print key "=" value
      found = 1
      next
    }
    { print }
    END { if (!found) print key "=" value }
  ' "$ENV_FILE" > "$tmp" || { rm -f "$tmp"; return 1; }
  chmod --reference="$ENV_FILE" "$tmp"
  mv "$tmp" "$ENV_FILE"
}

# 1) backup antes de mexer (se falhar, não publica)
log "cópia do banco antes da publicação"
"$APP_DIR/scripts/server/backup-docker.sh" --so-banco || die "backup falhou; nada foi alterado"

# 2) cópia da versão atual, para voltar se algo der errado
mkdir -p "$REL_DIR"
SNAP="$REL_DIR/antes-$SHA.tar.gz"
tar -czf "$SNAP" -C "$APP_DIR" --exclude='./.env' --exclude='./.env.*' --exclude='./.storage' --exclude='./node_modules' --exclude='*.tar.gz' --exclude='*.log' .

# Libera imagens de versões antigas que não estão ligadas a containers antes de baixar
# a nova versão. Sem isso, o servidor precisa manter toda a imagem anterior e a nova
# ao mesmo tempo, o que pode esgotar o disco durante o pull e impedir o rollback.
log "limpando imagens Docker sem uso antes do download"
docker image prune -af >/dev/null 2>&1 || true

diagnose() {
  log "diagnóstico da falha (etapa: ${STAGE:-desconhecida})"
  curl -sS --max-time 4 http://127.0.0.1:3000/api/ready 2>&1 | head -c 400 || true
  echo
  compose ps 2>&1 | tail -8 || true
  compose logs --tail 60 app 2>&1 | tail -60 || true
}

rollback() {
  diagnose
  log "ERRO na publicação: voltando para a versão anterior ($PREV)"
  install_tree "$SNAP" || true
  set_env_value EVOLUTION_PJE_LOGIN_ENABLED "$PREV_LOGIN_FLAG" || true
  if rebuild_and_up && wait_ready; then log "voltou para a versão anterior e está de pé"; else log "ATENÇÃO: a versão anterior também não subiu. Verifique: docker compose logs app"; fi
  exit 1
}

# 3) troca o código, baixa/constrói a imagem e migra
STAGE="copiar código"; install_tree "$TAR" || rollback
chmod +x "$APP_DIR"/scripts/server/*.sh
# MVP: o piloto de certificado/robô NÃO é mais ligado automaticamente. Para ligar de propósito, defina no .env
# EVOLUTION_PJE_LOGIN_ENABLED=1 e EVOLUTION_PJE_LOGIN_ORGS=<ids dos escritórios autorizados>.
if [ "$(env_get EVOLUTION_PJE_LOGIN_ENABLED)" = 1 ]; then
  log "piloto autenticado TJMG ligado manualmente no .env (só para EVOLUTION_PJE_LOGIN_ORGS)"
else
  log "piloto autenticado TJMG desligado"
fi
if [ "$FAST" = 1 ]; then
  STAGE="baixar imagens"; log "baixando as imagens prontas"
  export APP_IMAGE MIGRATE_IMAGE ROBOT_IMAGE
  { printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin >/dev/null; } || rollback
  ( compose pull app && compose --profile tools pull migrate && compose --profile robot pull robot ) || rollback
  docker logout ghcr.io >/dev/null 2>&1 || true
  unset GHCR_TOKEN
  BUILD_FLAG="--no-build"
else
  log "build (neste servidor)"
  STAGE="build"
  ( compose build && compose --profile tools build migrate ) || rollback
  # o "compose build" acima não inclui o perfil do robô: sem isto ficaria a imagem antiga dele
  if [ "$(env_get EVOLUTION_PJE_LOGIN_ENABLED)" = 1 ]; then compose --profile robot build robot || rollback; fi
  BUILD_FLAG=""
fi
log "migração"
STAGE="migração"
compose --profile tools run --rm migrate || rollback
log "subindo o app"
STAGE="subir o app"
compose up -d $BUILD_FLAG app || rollback
STAGE="esperar /api/ready (90 s)"; wait_ready || rollback

if [ "$(env_get EVOLUTION_PJE_LOGIN_ENABLED)" = "1" ]; then
  log "iniciando o worker limitado aos logins autorizados da Evolution"
  compose --profile robot up -d $BUILD_FLAG robot || rollback
  # sem isto os anexos baixados dos tribunais se perdem; só avisa, o app continua no ar
  robot_storage_ok || log "AVISO: o robô NÃO consegue gravar no volume de documentos (anexos dos tribunais não serão salvos). Verifique: docker compose --profile robot exec robot sh -c 'id; ls -ld /data/storage'"
else
  log "piloto judicial desligado: parando o worker dos portais"
  compose --profile robot stop robot || log "AVISO: confira manualmente se o worker dos portais parou"
fi

# Primários (opcional): só quando existe .env.primarios. Falha aqui não desfaz a publicação do LegalOS.
if [ -f "$APP_DIR/.env.primarios" ]; then
  log "atualizando o Primários"
  compose -f docker-compose.yml -f docker-compose.primarios.yml up -d --build --no-deps primarios || log "AVISO: o Primários não subiu. Verifique: docker compose -f docker-compose.yml -f docker-compose.primarios.yml logs primarios"
fi

if [ "$FAST" = 1 ]; then printf 'APP_IMAGE=%s MIGRATE_IMAGE=%s ROBOT_IMAGE=%s\n' "$APP_IMAGE" "$MIGRATE_IMAGE" "$ROBOT_IMAGE" > "$APP_DIR/.deployed-image"; fi
echo "$SHA" > "$APP_DIR/.deployed-sha"
"$APP_DIR/scripts/server/install-cron.sh" >/dev/null || log "aviso: install-cron.sh falhou (rode à mão)"
# guarda só as 6 últimas versões
ls -1t "$REL_DIR"/*.tar.gz 2>/dev/null | tail -n +13 | xargs -r rm -f
docker image prune -f >/dev/null 2>&1 || true
log "PUBLICADO: $SHA está no ar"
