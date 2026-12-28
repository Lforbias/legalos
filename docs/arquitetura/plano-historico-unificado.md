# Plano: histórico completo do processo

Situação: proposta, nada implementado. Escrito em 26/12/2026.

## Objetivo

Reunir também agenda, reuniões, WhatsApp, ligações e e-mail, sem mudar o desenho da tela.

**Tela (decidido em 26/12/2026):** a aba "Atividades e histórico" fica como era, só com o botão "Linha completa", que abre um painel lateral. Tudo o que for novo entra no painel. Sem botões de filtro e sem bloco "Próximos" na aba. Onde as etapas abaixo falam em histórico ou filtro, vale esta regra.

## Como está hoje

O histórico (`consolidatedHistory`, em `src/server/services/case-extras.service.ts`) junta andamentos, anotações, recursos, tarefas, prazos, intimações, petições, documentos e contas a pagar. Mostra no máximo 200 itens.

| Fonte | Onde está | Ligada ao processo? |
|---|---|---|
| Agenda e audiências | `AgendaEvent` | Sim (`caseId`, opcional) |
| Reuniões do Cowork e atas | `CoworkMeeting` | Sim (`caseId`, opcional) |
| Atendimento transcrito (Copiloto) | `ServiceSession` | Sim (`caseId`, opcional) |
| WhatsApp | `WhatsappMessage` | Só a conversa é ligada, e pode ter vários processos |
| Ligações | mensagem do tipo `call` na conversa | Igual ao WhatsApp |
| E-mail | `chat_email_conversations` | Não, nem ao cliente |

## Origens (filtro)

- **Cliente:** WhatsApp, ligações, e-mail, atendimentos.
- **Escritório:** tarefas, prazos, anotações, agenda, reuniões internas, documentos.
- **Troca:** petições, protocolos, intimações, publicações.
- **Tribunal e outra parte:** movimentações, recursos.

Audiência fica em "Troca". Documento recebido do cliente continua em "Escritório" até existir um campo que diga quem enviou.

## Etapas

Cada etapa é publicada e conferida sozinha.

### 1. Agenda, reuniões e atendimentos
**Feita em 26/12/2026 no computador local, sem commit nem publicação.**

- Incluir as três fontes em `consolidatedHistory`. Sem mudança no banco.
- Compromissos futuros ficam num bloco "Próximos", fora da linha do passado.
- Criar o filtro por origem na tela.
- Pronto quando: uma audiência marcada no processo aparece no histórico, e quem não tem permissão de agenda não a vê.

### 2. WhatsApp, ligações e linha do tempo do cliente
**Feita em 26/12/2026 no computador local, sem commit nem publicação.** Regra usada: os processos possíveis de uma conversa são os ligados a ela mais os do cliente; só com um único possível a entrada vai sozinha.

- A ficha do cliente ganha a linha do tempo, somando todos os processos e o que ainda não tem processo.
- Uma entrada por dia e por conversa ("WhatsApp, 23/12: 14 mensagens, 2 áudios"), que abre a conversa. Mensagem solta não vira item.
- Cada ligação é um item próprio.
- Conversa ligada a um só processo entra sozinha no histórico dele.
- Conversa ligada a vários processos: a entrada fica só na linha do tempo do cliente, com o botão "Marcar processo". Depois de marcada, aparece também no histórico do processo. Dá para trocar ou desfazer a marca.
- Um dia pode tratar de mais de um assunto: a marca aceita um ou mais processos. Ligações são marcadas uma a uma.
- Mudança no banco: tabela nova (conversa, dia ou ligação, processo, quem marcou, quando).
- Um contador na ficha mostra quantos dias estão sem marcar, para não ficarem esquecidos.
- Pronto quando: num cliente com dois processos, a conversa não marcada aparece só na ficha, a marcada aparece também no processo escolhido, e a de processo sigiloso continua invisível para quem não é da equipe (`conversationVisibility`).

### 3. E-mail
**Feita em 26/12/2026 no computador local, sem commit nem publicação** (migração 20270318000000). Na conversa de e-mail, o botão "Ligar a um cliente" abre um painel lateral. Uma entrada por assunto na linha do tempo.

- Mudança no banco: `client_id` e `case_id` em `chat_email_conversations`.
- Ligar ao cliente pelo endereço (cadastro e contatos). Se o endereço servir a mais de um cliente, ou a nenhum, fica para ligar à mão.
- O processo é escolhido à mão, ou automático quando o cliente tem um só.
- E-mails antigos: rodar a mesma regra uma vez.
- Pronto quando: um e-mail recebido de cliente conhecido aparece na linha do tempo dele.

## Fora deste plano

- Inteligência artificial para sugerir o processo de cada mensagem ou extrair pendências.
- Mostrar qualquer coisa disto no portal do cliente.
- Aba financeira dentro do processo.

## Decidido em 26/12/2026

Cliente com mais de um processo: a conversa fica no cliente até alguém marcar o processo à mão. Nada é adivinhado. Consequência aceita: o que ninguém marcar não aparece no histórico do processo.

## Riscos

- Volume: o limite de 200 itens precisa de paginação quando entrarem as conversas.
- Sigilo: toda leitura nova deve respeitar a permissão da fonte e o sigilo do processo.
