# Evolution — publicações e autenticação judicial

Checkpoint de implementação: 13/11/2026

Estado atual: as telas desta etapa foram ocultadas junto com o BOX durante a mudança para a reconstrução baseada no Astrea. Os registros e arquivos permanecem preservados.

## Entregue neste bloco

- A Controladoria da Evolution abre uma lista própria de publicações e movimentações já registradas no banco.
- A lista preserva o isolamento por organização e as regras de visibilidade de processos do serviço existente.
- O detalhe mostra origem, datas disponíveis, processo relacionado e histórico interno, sem registrar ciência ou enviar comandos ao tribunal.
- A busca global agora aponta para essa tela em vez da rota antiga do BOX.
- A tela de fontes mostra apenas estados e evidências sem revelar senha ou certificado; cadastros herdados são tratados como históricos e desligados no fluxo reconstruído.

## Limites e próximo bloqueio

- Não houve novo login em portal judicial nem captura ao vivo. Cadastros antigos e horários gravados não comprovam autenticação atual.
- O acesso ao cofre/gestão de credenciais da nova experiência continua sujeito ao fluxo de homologação já protegido no produto. Não foi reativado o BOX retirado nem contornada a trava de prévia.
- A tela `/integracoes` continua sendo o ponto existente para configurar fontes hoje disponíveis; a ligação de captura judicial precisa de autorização, segredo mantido no cofre, execução real e evidência verificável antes de ser considerada pronta.
- Nenhum código externo foi copiado: os serviços de leitura e evidência já existentes foram reaproveitados.

## Arquivos alterados

- `src/config/evolution-navigation.ts`
- `src/config/navigation.ts`
- `src/app/(evolution)/evolution/controladoria/page.tsx`
- `src/app/(evolution)/evolution/controladoria/comunicacoes/page.tsx`
- `src/app/(evolution)/evolution/controladoria/comunicacoes/[id]/page.tsx`
- `src/app/(evolution)/evolution/controladoria/fontes/page.tsx`

## Verificação

- `npm run typecheck`: passou.
- `npx eslint` nos arquivos alterados: passou.
- `npx vitest run src/tests/unit/evolution-navigation.test.ts`: 13 testes passaram.
- Não realizado: login real em tribunal, captura real, merge e deploy.
