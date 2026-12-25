# Primários (localhost)

Primeira versão. Conceito em `docs/primarios/CONCEITO.md`.

## Atendimento a clientes vinculados

Em Automações, **Atender clientes vinculados** (desligado por padrão) responde o cliente ligado à conversa, só sobre o processo dele.
Vale a regra do Portal do Cliente: processo compartilhado, sem sigilo, cliente como parte. A IA não recebe ferramentas, só os dados
liberados (`atendimento_ao_cliente` no LegalOS). Conversa marcada como número autorizado segue o outro caminho.

## Rodar

```bash
node primarios/server.mjs
```

Abre em http://localhost:3200 (mesma porta do Core: rode um ou outro).

Hoje `primarios/.env.local` aponta para um **LegalOS local de teste** (porta 3400, banco `legalos_primarios_teste`, configuração `legalos-primarios-teste` do `.claude/launch.json`), com a chave válida por 7 dias a partir de 24/12/2026 e o Drive desligado (`PRIMARIOS_SEM_DRIVE=1`). Sem esse arquivo, usa as chaves de `core-prototipo/.env.local`, que apontam para a produção.

A conversa usa o **Gemini** (`gemini-3.5-flash-lite`), com a chave em `primarios/.env.local`. Na faixa gratuita o Google pode usar o que é enviado: só dados inventados.

Telas: Início, Cérebro, Clientes, Processos (com o mapa do caminho), Memória, Aprovações, Lacunas. O botão **Falar** conversa por voz (Chrome ou Safari).

Só com dados inventados:

```bash
PRIMARIOS_DEMO=1 PRIMARIOS_PORT=3210 node primarios/server.mjs
```

## Regras de ação (`regras.mjs`)

- Leitura: livre, dentro do que a chave MCP permite.
- Tarefas e cartões: executam e ficam na auditoria.
- `propor_*`: cria proposta no LegalOS.
- Todo o resto: fila de Aprovações. Aprova-se pelo botão (no chat ou na tela) ou dizendo/digitando “aprovar” e o código criado em Aprovações (`aprovar.mjs`). A frase é tratada no servidor e não vai para a IA.
- `ajustar.mjs` corrige detalhes antes de gravar (ex.: caso sem CNJ fica sem número).

Há duas vozes, Primárias (feminina) e Primários (masculina). Com a Kokoro instalada em `voz/`, são geradas neste computador, grátis e sem limite (`pf_dora` e `pm_alex`). Para instalar:

```bash
python3 -m venv voz/.venv && voz/.venv/bin/pip install kokoro-onnx soundfile
for f in kokoro-v1.0.onnx voices-v1.0.bin; do curl -L -o voz/$f https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$f; done
```

Sem ela (ou com `PRIMARIOS_VOZ=gemini`), usa o Gemini. Sem cota, a resposta fica só escrita; não há troca para a voz do navegador. O plano gratuito permite cerca de 10 falas por dia em cada modelo de voz; para uso real é preciso ativar o faturamento da chave.

## O que fica neste computador

`primarios/dados/` (fora do git): memórias, lacunas, aprovações e auditoria. Pode conter dados de clientes.

## Ainda não tem

- Envio de e-mail e WhatsApp: depende de existir a ferramenta no MCP. Ligação não existe.
- Perfis de acesso: quem abre usa a permissão da chave MCP.
- Leitura de PDF no Drive.
- Palavra de ativação por voz (o Core tinha). Na conversa por voz o pedido é enviado sozinho: tarefas internas executam na hora.
- Memórias, telas da RUTE e roteiros dela: a RUTE continua no LegalOS.

## Envio de e-mail e WhatsApp

As ferramentas `enviar_whatsapp` e `enviar_email` só existem se o servidor do LegalOS tiver `LEGALOS_MCP_SEND=1`. No Primários sempre pedem aprovação; outro aplicativo ligado ao conector com permissão de execução depende da própria confirmação. Precisam do WhatsApp conectado e da caixa de e-mail ligada no LegalOS.

## WhatsApp do Primários e automações

Na tela Automações, marque o seu número: o que ele mandar para o WhatsApp do escritório é respondido pelo Primários (`canal.mjs`). Por esse caminho valem as mesmas regras do site (o que precisa de aprovação fica na fila; dá para aprovar com o código, que fica visível na conversa). Automações só consultam. Autorizar um número, ou criar uma automação que envia para ele, é a aprovação desses envios; mensagens a clientes pedidas por você continuam pedindo aprovação (o atendimento ao cliente vinculado, se ligado, não pede). Tudo roda só com o Primários ligado. Para o QR Code, o servidor do LegalOS precisa de `WHATSAPP_QR_ENABLED=1`.
