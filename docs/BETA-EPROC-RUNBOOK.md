# Beta local TJSP/eproc — roteiro de teste (29/11/2026)

**Objetivo:** fazer a jornada do cliente funcionar, ponta a ponta, só no LegalOS. Um único motor e um único cofre.

> Conectar o tribunal (certificado A1 + QR do autenticador) → importar o acervo → abrir um processo → **Sincronizar** → ver os eventos e os documentos no próprio processo.

## O que mudou neste corte

| Antes | Agora |
|---|---|
| Para importar o acervo, o robô do LegalOS usava o cofre. Para sincronizar um processo, o botão usava o Box Lab, com outra sessão e login manual. | Os dois usam **o mesmo robô e o mesmo acesso do cofre**. O botão do processo cria um trabalho `SYNC_CASE` na fila `robot_jobs`. |
| O Box Lab precisava estar aberto, autenticado e com heartbeat. | Não precisa. O robô entra no tribunal com o certificado + TOTP, consulta o processo e grava tudo direto no LegalOS. |
| O ponto de sincronização ficava em arquivo local cifrado. | Fica em `eproc_case_sync_states`, no banco, e só é gravado **depois** da ingestão. |

A captura reaproveita exatamente o código validado no Box Lab (`EprocBrowserSession.lookup`): leitura dos eventos, links dos anexos, a correção para o PDF que vem embrulhado em HTML e a retrocarga em lotes. A ingestão reaproveita `ingestCourtSync` e `ingestCourtDocument`, com idempotência e conferência de SHA-256. Somente leitura.

**Arquivos**

- `src/server/robots/eproc-case-sync.ts` (novo)
- `src/server/services/eproc-case-sync.service.ts` (novo)
- `src/server/robots/pje-runner.ts`
- `src/app/api/box/jobs/route.ts` e `[jobId]/route.ts`
- `src/app/(dashboard)/processos/[id]/page.tsx`: o botão aparece em processos TJSP ou com CNJ `8.26`
- `prisma/migrations/20270126000000_eproc_case_sync`
- `box-lab-ui/**/*.d.mts`: tipos
- `scripts/robot-worker.ts`: `ROBOT_HEADLESS`, `ROBOT_CHROME_CHANNEL`
- `scripts/beta-eproc.sh`
- `next.config.ts`

Para voltar ao Box Lab, use `BOX_CASE_SYNC_ENGINE=boxlab`.

## Preparar (uma vez)

1. Libere espaço em disco: são necessários pelo menos 5 GB.
2. No `.env.local`, garanta:
   ```
   EVOLUTION_PJE_LOGIN_ENABLED=1
   ROBOT_HEADLESS=0            # para ver a janela do robô durante o beta
   ROBOT_CHROME_CHANNEL=chrome # usa o Google Chrome do Mac (opcional)
   ```
   `DATABASE_URL`, `CERT_ENCRYPTION_KEY` e `MFA_ENCRYPTION_KEY` precisam continuar definidas, como já estavam.
3. Rode a conferência e as migrations:
   ```
   cd ~/Downloads/legalos
   bash scripts/beta-eproc.sh
   ```

## Rodar

- **Terminal 1:** `npm run dev` (http://localhost:3000; se a porta estiver ocupada, use `npm run dev -- -p 3001`).
- **Terminal 2:** `npx tsx scripts/robot-worker.ts`.
- Ligue a **VPN Brasil**.
- O Box Lab não precisa estar rodando. Se estiver, pode desligar para não confundir os avisos.

## Testar a jornada do cliente

1. Entre no LegalOS, vá em **Integrações → Central de Conexões** e escolha **TJSP · 1º grau (eproc)**.
2. Selecione o certificado A1 do cofre e leia o **QR do autenticador**. O segredo é extraído no próprio navegador. Salve.
3. Acompanhe o terminal do card até ficar **Conectado**. Se pedir ação (captcha, 2FA inicial, senha), resolva e clique **Testar de novo**.
4. Clique **Importar acervo no LegalOS** e espere o resultado: novos, já existentes, lista completa ou parcial.
5. Abra um processo importado e clique **Sincronizar TJSP/eproc**. O status atualiza sozinho a cada 3 s.
6. Confira, no processo:
   - **Linha do tempo:** eventos com origem do tribunal.
   - **Documentos:** PDFs ligados aos eventos.
   - **Mensagem do botão:** completo ou parcial, com quantos documentos estão pendentes ou falharam.
7. Clique **Sincronizar** de novo. Não pode duplicar eventos nem documentos, e os anexos pendentes continuam a ser baixados em lotes de 10.

## Se algo falhar

Leia o Terminal 2 e a mensagem do card ou do botão:

| Mensagem | Causa provável |
|---|---|
| "Conecte o eproc deste tribunal…" | Não há acesso TJSP conectado no escritório: refaça os passos 1 a 3. |
| "…não encontrei a caixa de pesquisa…" | O login passou, mas caiu numa tela diferente. Rode com `ROBOT_HEADLESS=0` e veja a janela. |
| "O LegalOS recusou o resultado…" | Falha de validação na ingestão: veja o texto da mensagem. |
| Documento "acima de 8 MB" ou "não parece PDF" | Fica como falha; os outros seguem. |

Nada vai para o tribunal além de login e leitura. Não há peticionamento.
