# Assinatura LegalOS: como o link e o código chegam ao signatário

A Assinatura LegalOS manda ao signatário (1) um **link pessoal** e (2) um **código de 6 dígitos**, por **e-mail** ou por **WhatsApp do escritório**. Sem pelo menos um dos dois canais funcionando, o código não chega e a pessoa não consegue assinar. A tela `/assinaturas` (card "Assinatura LegalOS") mostra o que falta e ensina o caminho.

## 1. E-mail (SMTP)

Por padrão o servidor usa o driver `console`, que **não entrega e-mail** (só registra no log). Para entregar de verdade:

1. Escolha um provedor SMTP (Google Workspace com senha de app, Zoho, Brevo, Amazon SES…) e um remetente do **seu domínio**, com SPF e DKIM no DNS (sem isso o e-mail cai no spam).
2. No `.env.production` do servidor:
   ```
   MAIL_DRIVER=smtp
   SMTP_HOST=smtp.seuprovedor.com
   SMTP_PORT=587            # 465 com SMTP_SECURE=true
   SMTP_USER=usuario
   SMTP_PASS=senha-ou-senha-de-app
   MAIL_FROM="LegalOS <nao-responda@seudominio.com.br>"
   ```
   `SMTP_USER` e `SMTP_PASS` vão juntos (ou nenhum dos dois). Sem `SMTP_SECURE=true` o sistema exige STARTTLS; `SMTP_ALLOW_PLAIN=1` existe só para testes locais.
3. Reinicie o app e teste: `npm run mail-test -- seu@email.com`. O `npm run check:prod` também confere.
4. Em `/assinaturas`, o aviso "o servidor não está configurado para enviar e-mail" some.

Mais detalhes (fila de e-mails, reenvio): `docs/cobranca-e-email.md`.

## 2. WhatsApp do escritório

O WhatsApp é o mesmo da tela **Atendimento → Configurações → Número do WhatsApp** (`/atendimento/configuracoes?aba=conexao#chat-conexao`). Quem tem a permissão "whatsapp:manage" conecta; é preciso 2FA ativo na conta.

| Conexão | Como | Para assinatura |
|---|---|---|
| **API oficial da Meta** (recomendada) | colar ID do número, ID da conta (WABA) e token; ver `docs/whatsapp.md` | exige **modelos aprovados** (abaixo) para iniciar a conversa |
| **QR-Code** (não oficial) | ler o QR com o celular | manda texto livre, sem modelo; risco de banimento do número |

### Modelos exigidos pela Meta (conexão oficial)
A Meta só deixa a empresa **começar** uma conversa com um **modelo de mensagem aprovado**. Texto livre só é aceito se a pessoa escreveu para o escritório nas últimas 24 horas. Como o signatário normalmente nunca escreveu, o LegalOS usa dois modelos (idioma `pt_BR`):

- `legalos_assinatura_link` — categoria **Utilidade**, 3 variáveis: `{{1}}` nome, `{{2}}` documento, `{{3}}` link.
- `legalos_assinatura_codigo` — categoria **Autenticação**, 1 variável (o código) com botão "Copiar código".

Como criar: em `/assinaturas`, no passo a passo, clique em **Criar modelos na Meta** (precisa do WABA ID e da permissão de WhatsApp). A aprovação leva de minutos a cerca de 1 dia; depois clique em **Sincronizar modelos**. Também dá para criar com esses mesmos nomes no Gerenciador do WhatsApp da Meta.

Enquanto os modelos não estiverem aprovados, o LegalOS tenta texto livre e, se a Meta recusar, usa o **e-mail** do signatário (se foi informado e o SMTP estiver ativo). Quando isso acontece o aviso aparece na tela de envio e o evento "Link enviado" guarda o canal real.

### Mensagem de teste
Com o WhatsApp conectado aparece **Enviar mensagem de teste**: manda uma mensagem do tipo assinatura (com link que **não funciona**, sem documento) para o seu celular. Use antes do primeiro envio real.

### Erros comuns (traduzidos na tela)
- Número sem WhatsApp / inválido (Meta 131026): confira o celular; use e-mail.
- Fora da janela de 24 h (131047): falta modelo aprovado.
- Número de teste da Meta fora da lista de destinatários (131030): adicione o número na lista ou use o número definitivo.
- Limites e bloqueios (131048, 131056, 130429, 131049, 131031, 131042): aguardar ou regularizar na Meta.
- Modelo inexistente, pausado ou com variáveis diferentes (132000, 132001, 132012, 132015, 132016): recriar os modelos.
- Token recusado (190): gerar token novo e reconectar.

> Estado honesto: o envio por modelo foi escrito conforme a documentação pública da Cloud API e testado com a Meta **simulada**. Faça o primeiro teste real com a mensagem de teste.

## WhatsApp na tela (criação e reenvio)

- **Criação do pedido**: cada signatário tem os botões **E-mail | WhatsApp** (antes era uma lista). Com o WhatsApp do escritório desconectado, o botão aparece desligado com a explicação, e o passo a passo fica logo acima.
- **Reenvio por WhatsApp** (linha de cada pedido pendente, em Assinaturas e na aba Documentos): "Enviar por WhatsApp" gera um link novo (o anterior deixa de valer) e manda pelo WhatsApp do escritório, mesmo para quem foi cadastrado só com e-mail, desde que tenha celular válido. O código de verificação continua indo pelo canal cadastrado. Sem celular ou com o WhatsApp desconectado, o botão recusa e explica o motivo. Se a entrega falhar, o link aparece para o escritório repassar.
- No servidor atual o WhatsApp é por **QR-Code** (texto livre, sem modelos da Meta); as regras de modelo aprovado só valem para a API oficial.
