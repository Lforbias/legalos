# Primários — conceito (rascunho 1, 24/12/2026)

Primeira versão construída em `primarios/` (localhost) em 24/12/2026; ver o README de lá.

## O que é

O sistema operacional do escritório e o seu segundo cérebro: uma plataforma própria, fora das telas do LegalOS, em que a IA consulta, organiza, propõe e executa. Substitui a RUTE quando fizer tudo o que ela faz.

- **LegalOS** continua sendo o SaaS principal e a fonte oficial dos dados.
- **Primários** é onde se trabalha e se pensa. Fala com o LegalOS só pelo conector MCP.
- **Banco informacional** é a camada que arruma os dados para a IA entender.

## Quem usa

| Pessoa | Acesso |
|---|---|
| Advogado principal | Tudo: visão do escritório, aprovações, lacunas, configuração |
| Advogados | Seus clientes e processos |
| Equipe | O que o perfil dela já permite no LegalOS |

O Primários não cria permissão nova: enxerga o que a pessoa enxerga no LegalOS.

## Os cinco sentidos

1. **Ouvir** (a ideia do "sensor auditivo"): falar com ele, ditar, resumir reunião e atendimento. Só com microfone ligado por quem usa.
2. **Ver:** cliente, perfil, processo, linha do tempo, documentos, agenda, pendências.
3. **Lembrar:** o que foi decidido, combinado e aprendido sobre cada cliente e processo.
4. **Agir:** criar tarefa, agendar, redigir, documentar.
5. **Falar para fora:** e-mail, WhatsApp e ligação.

## Telas

- **Meu dia:** o que vence, o que mudou, o que espera aprovação.
- **Cliente:** quem é, histórico, conversas, contratos, processos.
- **Processo:** onde está, o que aconteceu, o próximo passo.
- **Conversa:** perguntar e mandar fazer, por texto ou voz.
- **Aprovações:** tudo o que ele quer gravar ou enviar.
- **Lacunas:** o que ele ainda não sabe fazer.

Desenho próprio, com as cores e a fonte do LegalOS: menu no topo, barra de pedido no centro, os próximos 7 dias e o que espera por você. Os repositórios são só referência de ideia, não de layout.

## O ciclo que faz o sistema crescer

1. O advogado pede algo que o Primários não consegue fazer.
2. Ele registra a lacuna: pedido, quem pediu, em qual processo, quantas vezes.
3. Você prioriza a fila.
4. A função é criada no LegalOS e exposta no MCP.
5. O Primários passa a fazer, e avisa quem pediu.

Este é o diferencial do projeto: o uso diário vira o plano de desenvolvimento.

## Banco informacional

Não duplicar o banco. O dado oficial fica no LegalOS; por cima entram:

- **Ficha do cliente e do processo:** resumo curto e atualizado, montado dos registros.
- **Memória:** um fato por registro, com origem, data, autor e a qual cliente ou processo pertence. Fato inferido pela IA só vale depois de confirmado por uma pessoa.
- **Separação por cliente:** memória de um nunca entra na conversa de outro.

A RUTE já tem memórias por pessoa, cliente e processo (`rute-memory.service.ts`). É o ponto de partida.

## Regras de ação

Decidido em 24/12/2026: tudo o que sai do escritório só sai com aprovação; tarefas internas executam.

| Ação | Regra |
|---|---|
| Consultar | Livre, dentro da permissão |
| Tarefa interna, rascunho, anotação | Executa e registra |
| Prazo, dinheiro, exclusão | Só com aprovação |
| E-mail, WhatsApp, ligação | Sempre com aprovação |

Toda ação fica em registro de auditoria.

## O que já existe

| Peça | Situação |
|---|---|
| Conector MCP | Pronto (`/api/mcp`). Avaliação em `docs/mcp/AVALIACAO-MCP.md`: ferramentas demais e algumas gravam sem aprovação |
| MCP enxuto do escritório | Em localhost, branch `claude/mcp-escritorio`, sem aprovação |
| Tela com IA e voz | `core-prototipo/`, somente leitura |
| Memória, propostas, auditoria | Na RUTE |
| E-mail e WhatsApp | No LegalOS |
| Ligação | Não existe. O LegalOS só registra chamadas do WhatsApp |

## Etapas

0. **Desenho:** seu design e este conceito fechados.
1. **Ver e perguntar:** Primários em localhost, evoluindo do Core, com Meu dia, Cliente e Processo.
2. **Lacunas e memória.**
3. **Agir**, com aprovação.
4. **Falar para fora:** e-mail, WhatsApp e, por último, ligação.
5. **Aposentar a RUTE**, quando houver paridade.

## Pontos de atenção

- **Ligação** precisa de um provedor de telefonia pago e de um endereço na internet; só localhost não basta.
- **WhatsApp por QR** com envio automático pode levar a bloqueio do número.
- **Sigilo:** dados de clientes vão para o provedor da IA. Definir qual provedor e sob qual contrato antes de usar dados reais.

## Referências

- [javis-os](https://github.com/blogminhquy/javis-os): vale aproveitar as ideias de permissão imposta no código, memória legível com histórico, registro de cada ferramenta usada e voz rápida que passa o trabalho pesado ao modelo principal. Não aproveitar o autoaprendizado sem revisão nem o acesso ao terminal.
- [J.A.R.V.I.S](https://github.com/BolisettySujith/J.A.R.V.I.S): assistente de comandos de voz para Windows, sem IA generativa nem memória. Serve só de inspiração.

## Decisões tomadas

1. O Primários substitui a RUTE e absorve o Core.
2. "Advogado principal" é um perfil (ainda não implementado).
3. Tudo o que sai do escritório só sai com aprovação.
