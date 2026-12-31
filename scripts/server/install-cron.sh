#!/usr/bin/env bash
# Instala os agendamentos do LegalOS em /etc/cron.d/legalos (como root). Pode rodar de novo sem problema.
#   a cada minuto  → entrega de webhooks
#   a cada 2 min   → envio automático de documentos ao Google Drive
#   a cada 5 min   → fila de e-mails e SLA de resposta do Chat
#   a cada 5 min   → aviso por e-mail ao dono (rotina parada, baixa com falha, item preso)
#   de hora em hora → resumo do dia ao dono da plataforma (um por dia, a partir das 8h; só se ligado no painel)
#   a cada 10 min  → assinatura própria (expira pedidos vencidos, refaz PDF selado) e, a cada 15, conferência da Assina AI
#   a cada 15 min  → avisos judiciais (intimação nova ao responsável, falha de captura, resumo das 8h)
#   a cada 30 min  → publicações do DJEN (fonte pública, não é Box)
#   a cada 5 min   → andamentos do DataJud (pedidos da tela primeiro; cada processo 1× por dia)
#   Box retirado: sem captura judicial, peticionamento, autos ou robôs
#   09:00 (diário)  → assistente de BPO financeiro (domingo roda a semanal; dia 1, a mensal)
#   de hora em hora → conteúdo público: captura de fontes e campanhas (só se ligados no ambiente)
#   02:30 (diário) → conferência da trilha de auditoria
#   03:00 (diário) → backup criptografado
#   domingo 04:00  → verificação (restauração de teste) do último backup
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "rode como root (sudo)"; exit 1; }
S="$(cd "$(dirname "$0")" && pwd)"
chmod +x "$S"/*.sh
mkdir -p /var/backups/legalos && chmod 700 /var/backups/legalos
touch /var/log/legalos-cron.log /var/log/legalos-backup.log && chmod 600 /var/log/legalos-*.log
cat > /etc/cron.d/legalos <<CRON
# Gerado por scripts/server/install-cron.sh — não edite à mão (rode o script de novo)
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
* * * * *    root $S/cron-call.sh webhooks
*/5 * * * *  root $S/cron-call.sh mail
*/2 * * * *  root $S/cron-call.sh drive
17 * * * *   root $S/cron-call.sh billing
7 * * * *    root $S/cron-call.sh whatsapp-billing
22 * * * *   root $S/cron-call.sh document-reminders
4-59/15 * * * * root $S/cron-call.sh pix-itau
*/5 * * * *  root $S/cron-call.sh chat-sla
* * * * *  root $S/cron-call.sh chat-extras
*/10 * * * * root $S/cron-call.sh assinatura-propria
6-59/15 * * * * root $S/cron-call.sh assinaai
*/15 * * * * root $S/cron-call.sh push-due
*/5 * * * *  root $S/cron-call.sh daily-manager
3-59/15 * * * * root $S/cron-call.sh judicial-alerts
*/30 * * * * root $S/cron-call.sh djen
1-59/5 * * * * root $S/cron-call.sh datajud
0 9 * * *    root $S/cron-call.sh bpo
41 * * * *   root $S/cron-call.sh audience
12 * * * *   root $S/cron-call.sh admin-digest
2-59/5 * * * * root $S/cron-call.sh ops-alerts
30 2 * * *   root $S/cron-call.sh audit-chain
0 3 * * *    root $S/backup-docker.sh >> /var/log/legalos-backup.log 2>&1
0 4 * * 0    root $S/verify-backup-docker.sh >> /var/log/legalos-backup.log 2>&1
CRON
chmod 644 /etc/cron.d/legalos
cat > /etc/logrotate.d/legalos <<'LR'
/var/log/legalos-*.log {
  weekly
  rotate 8
  compress
  missingok
  notifempty
}
LR
echo "Instalado. Conferir: cat /etc/cron.d/legalos"
echo "Teste agora:  $S/cron-call.sh webhooks && echo ok;  $S/backup-docker.sh;  $S/verify-backup-docker.sh"
