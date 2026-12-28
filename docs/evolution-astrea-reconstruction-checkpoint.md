# Evolution — reconstrução guiada pelo Astrea

Checkpoint: 13/11/2026

## Decisão aplicada

- As entradas do BOX foram removidas da navegação da Evolution.
- Publicações e fontes oficiais ficam no Jurídico da Evolution; não reativam os módulos do BOX.
- O catálogo nacional e a tela Fontes e Conexões estão acessíveis a quem tem `integrations:manage`.
- O login privado segue desligado por padrão. `EVOLUTION_PJE_LOGIN_ENABLED=1` habilita somente o teste PJe TRF3 · 1º grau, por meio do fluxo da Evolution.
- O worker só processa esse trabalho de login marcado; consulta automática e filas do BOX permanecem bloqueadas.
- Nenhum cadastro, credencial, publicação ou histórico foi apagado.

## Referência disponível

- O Astrea está aberto no navegador, mas a sessão expirou. O conteúdo interno não está acessível para mapear a experiência com precisão.
- O arquivo de requisitos já enviado pelo usuário descreve a ficha processual, a passagem de caso consultivo para judicial, carteira, partes, equipe, linha do tempo, tarefas, prazos, documentos, honorários e operação da Controladoria. Também orienta que o BOX antigo fique suspenso até homologação.
- “Paridade funcional” será implementada com código próprio e identidade da Evolution; nenhum código, texto protegido ou marca do Astrea será copiado.

## Próximo bloco após acesso à referência

1. Observar Astrea: carteira/lista, ficha processual, publicações e configuração de fontes/autenticação.
2. Mapear cada fluxo para serviços e dados que já existem no LegalOS.
3. Definir a nova experiência e implementar um fluxo por vez, sem ligar captura judicial até haver evidência real.

## Verificação desta etapa

- O acesso privado eproc/e-SAJ/PROJUDI e outros destinos continua indisponível até endpoint, adaptador e autorização serem validados.
- O teste de login não persiste sessão nem habilita consulta de autos ou peticionamento.
- O catálogo usa o CNJ como referência para a cobertura institucional; URL e motor de cada portal ainda precisam de validação específica antes da integração.

- Typecheck passou.
- ESLint passou após a retirada das importações do BOX da Controladoria.
- 19 testes focados passaram, incluindo navegação, estado do login judicial e retirada do BOX.
- Não houve login no Astrea, publicação, deploy ou merge.
