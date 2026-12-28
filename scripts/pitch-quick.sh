#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT_DIR="$PWD"
docker compose -f compose.pitch.yml up -d db
DEMO_DIR=$(mktemp -d /tmp/legalos-pitch.XXXXXX)
cp -R src prisma public scripts "$DEMO_DIR/"
cp tsconfig.json next.config.ts postcss.config.mjs package.json "$DEMO_DIR/"
ln -s "$ROOT_DIR/node_modules" "$DEMO_DIR/node_modules"
cd "$DEMO_DIR"
# Nenhum .env ou credencial real é copiado para a demo.
export DATABASE_URL='postgresql://pitch:pitch_local_only@127.0.0.1:5439/legalos_pitch_demo'
export APP_URL='http://localhost:3200'
export MFA_ENCRYPTION_KEY='BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc='
export REGISTRATION_MODE=closed WHATSAPP_QR_DISABLE_RESUME=1 NEXT_TELEMETRY_DISABLED=1
export STORAGE_DIR="$DEMO_DIR/storage"
for i in {1..30}; do
  if docker exec legalos-pitch-db-1 pg_isready -U pitch -d legalos_pitch_demo >/dev/null; then break; fi
  sleep 1
done
node_modules/.bin/tsx scripts/migrate.ts
COUNT=$(docker exec legalos-pitch-db-1 psql -U pitch -d legalos_pitch_demo -tAc 'SELECT count(*) FROM "users"')
if [ "$COUNT" = "0" ]; then node_modules/.bin/tsx scripts/demo-seed.ts; fi
exec node_modules/.bin/next dev --webpack --hostname 127.0.0.1 --port 3200
