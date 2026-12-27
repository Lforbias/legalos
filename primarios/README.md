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

## Ligações marcadas

Peça na conversa (site ou WhatsApp): "me ligue amanhã às 9 para lembrar da audiência". Marcar é a aprovação: na hora, o Primários liga pelo WhatsApp **para o número autorizado em Automações**, fala o aviso e desliga. Sem atender, tenta de novo em 2 minutos e depois escreve. Desligado no horário (mais de 1 hora de atraso): só escreve. A lista, com cancelamento, fica em Automações.

Precisa de: `LEGALOS_MCP_SEND=1` e `LEGALOS_WHATSAPP_CALLS=1` no servidor do LegalOS, número conectado por QR-Code, chave MCP com permissão de executar e a voz local (Kokoro).

A ligação usa a biblioteca `baileys-voip`, **não oficial e muito nova**: o WhatsApp pode bloquear o número.

### Conversa na ligação

Com a transcrição local instalada, depois do aviso o Primários ouve, responde e anota (em turnos: espere a resposta, que leva alguns segundos). Diga "tchau" para desligar. Valem as regras do site; aprovações não são feitas por telefone. O áudio não é gravado; o texto fica na lista de ligações. Limites: 12 falas e 8 minutos.

    primarios/voz/.venv/bin/pip install faster-whisper
    primarios/voz/.venv/bin/python -c "from faster_whisper import download_model; download_model('small', output_dir='primarios/voz/whisper-small')"

A imagem do servidor (`primarios/Dockerfile`) já inclui a transcrição (cerca de 500 MB a mais).

## Relatório do dia

Em Automações, **Relatório do dia**: escolha hora, dias e o seu número. O código busca no LegalOS agenda (hoje e amanhã), suas tarefas em aberto, prazos vencidos e dos próximos 7 dias, intimações, movimentações, processos novos e mensagens de WhatsApp desde o último envio, e manda por escrito. A IA não participa. Com **Ligar** marcado, também liga e fala o resumo (só até 1 hora depois do horário). E-mail recebido não entra. Precisa do computador ligado.

## Segundo MCP: dossiê do cliente

`dossie-mcp.mjs` é um servidor MCP (stdio), só de leitura, sobre os dossiês que o LegalOS grava no Drive. Ferramentas: `clientes_buscar`, `cliente_situacao`, `cliente_processos`, `processo_ler` e `cliente_conversas`.

Precisa de `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `DOSSIE_PASTA_ID` (o id da pasta LegalOS / Dossiês, que aparece no endereço dela no Drive) e do Drive conectado na tela dos Primários, com uma conta que enxergue essa pasta. Os valores podem ficar em `primarios/.env.local`.

```
node primarios/dossie-mcp.mjs
```

Quem usa este servidor lê tudo o que está nos dossiês, sem as permissões do LegalOS.

