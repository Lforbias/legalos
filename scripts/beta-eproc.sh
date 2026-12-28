#!/usr/bin/env bash
# Beta local TJSP/eproc — confere o ambiente e prepara o banco. Não mostra valores de segredos.
#   bash scripts/beta-eproc.sh          → confere + aplica migrations
set -u
cd "$(dirname "$0")/.."
ok()   { printf "  \033[32m✔\033[0m %s\n" "$1"; }
bad()  { printf "  \033[31m✘\033[0m %s\n" "$1"; FAIL=1; }
FAIL=0
echo "1) Disco"
FREE_GB=$(df -g . | awk 'NR==2{print $4}')
[ "${FREE_GB:-0}" -ge 5 ] && ok "${FREE_GB} GB livres" || bad "Só ${FREE_GB:-?} GB livres — libere espaço (Lixeira, ~/Library/Caches, node_modules das cópias legalos-pr*)."
echo "2) Node"
node -v >/dev/null 2>&1 && ok "Node $(node -v)" || bad "Node não encontrado"
echo "3) Variáveis (.env / .env.local) — só presença"
has() { grep -hqsE "^\s*$1\s*=\s*\S" .env.local .env || [ -n "${!1:-}" ]; }
for k in DATABASE_URL CERT_ENCRYPTION_KEY MFA_ENCRYPTION_KEY; do has $k && ok "$k definida" || bad "$k ausente"; done
if grep -hqsE '^\s*EVOLUTION_PJE_LOGIN_ENABLED\s*=\s*1' .env.local .env; then ok "EVOLUTION_PJE_LOGIN_ENABLED=1"; else bad "Falta EVOLUTION_PJE_LOGIN_ENABLED=1 (adicione no .env.local)"; fi
if grep -hqsE '^\s*BOX_CASE_SYNC_ENGINE\s*=\s*boxlab' .env.local .env; then bad "BOX_CASE_SYNC_ENGINE=boxlab manda o botão para o Box Lab; remova para usar o cofre"; else ok "Botão do processo usa o robô do cofre"; fi
echo "4) Navegador do robô"
if grep -hqsE '^\s*ROBOT_CHROME_CHANNEL\s*=\s*chrome' .env.local .env; then ok "Robô usa o Google Chrome instalado (ROBOT_CHROME_CHANNEL=chrome)";
elif node -e "process.exit(require('fs').existsSync(require('playwright-core').chromium.executablePath())?0:1)" >/dev/null 2>&1; then ok "Chromium do Playwright instalado";
else bad "Sem navegador para o robô: rode 'npx playwright install chromium' ou adicione ROBOT_CHROME_CHANNEL=chrome no .env.local"; fi
[ $FAIL -eq 0 ] || { echo; echo "Corrija os itens ✘ e rode de novo."; exit 1; }
echo "5) Migrations"
npm run -s db:migrate || { echo "Falha nas migrations."; exit 1; }
cat <<'TXT'

Pronto. Agora abra DOIS terminais nesta pasta:
  Terminal 1:  npm run dev                      (http://localhost:3000)
  Terminal 2:  npx tsx scripts/robot-worker.ts  (robô que faz login e sincroniza)
Ligue a VPN Brasil antes de testar o eproc.
Roteiro completo: docs/BETA-EPROC-RUNBOOK.md
TXT
