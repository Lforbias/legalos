# Beta local PJe — login por certificado A1 (03/12/2026)

**Objetivo:** o robô do LegalOS entra no PJe com o certificado A1 do cofre, sem o PJeOffice instalado. É o primeiro passo; depois vêm importar o acervo e sincronizar processos, como no TJSP/eproc.

## Como funciona

No login nacional do PJe (`sso.cloud.pje.jus.br`), o botão "Seu certificado digital" pede ao PJeOffice (`localhost:8800`) que assine um desafio. O robô faz esse papel:

1. Lê o desafio na própria tela do login.
2. Assina o desafio com o A1 do cofre usando MD5withRSA, o mesmo algoritmo do PJeOffice. A chave privada fica só em memória.
3. Envia a assinatura e a cadeia do certificado (PkiPath) ao endereço fixo `…/auth/realms/pje/pjeoffice-rest`, com os cookies da própria sessão.
4. Preenche o código no formulário e entra. Se o PJe pedir o código do autenticador, o robô usa a chave cadastrada.

Arquivos: `src/lib/robots/pje/pjeoffice.ts` (novo), `src/lib/robots/pje/login.ts`, `src/server/robots/pje-runner.ts`.

## Tribunais

| Tribunal | Sistema | Onde conectar |
|---|---|---|
| TRF3 · 1º/2º grau | PJe | Central de Conexões → TRF3 |
| TRT12 · 1º/2º grau | PJe | Central de Conexões → TRT12 |
| TRT14 · 1º/2º grau | PJe (novo destino) | Central de Conexões → TRT14 |
| TRF2 (RJ, ES, 2º grau) | **eproc** | Mesmo motor da beta TJSP (já cadastrado) |

## Rodar

Faça o mesmo preparo do `docs/BETA-EPROC-RUNBOOK.md`: `EVOLUTION_PJE_LOGIN_ENABLED=1`, `ROBOT_HEADLESS=0`, VPN Brasil (fora do Brasil o PJe responde 403).

- Terminal 1: `npm run dev`
- Terminal 2: `npx tsx scripts/robot-worker.ts`

## Testar

1. **Integrações → Central de Conexões** → escolha, por exemplo, **TRT12 · 1º grau**.
2. Selecione o certificado A1 do cofre. A chave do autenticador só é necessária se o seu login no PJe pede código; senão deixe em branco.
3. Salve e acompanhe o terminal do card até ficar **Conectado**.

| Mensagem | Causa provável |
|---|---|
| "O PJe recusou a assinatura do certificado digital" | O SSO não aceitou a assinatura ou a cadeia. Mande o print do terminal. |
| "O PJe recusou o certificado digital" | O SSO voltou ao formulário. O certificado pode estar vencido ou sem cadastro no PJe. |
| "…pediu o código do 2º fator, mas a chave dele não está cadastrada" | A conta tem autenticador: atualize o acesso com o QR. |
| "Depois do login o PJe mostrou uma tela inesperada" | Pode ser a página de pré-cadastro (advogado sem cadastro naquele PJe). Veja o diagnóstico da tela. |

Nada vai para o tribunal além do login. Ainda não há leitura de processos nem peticionamento.
