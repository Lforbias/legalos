# Pix Itaú: cobrança de honorários com baixa automática

Fluxo: no lançamento a receber (honorário, inclusive o que nasce de um contrato de êxito), a pessoa clica em **Gerar Pix**
(cob imediata, válida por 7 dias) ou **Gerar Pix com vencimento** (cobv, vence na data do lançamento e aceita pagamento
até 30 dias depois). A tela mostra o QR Code e o Pix Copia e Cola para enviar ao cliente. Quando o cliente paga, o Itaú
chama o webhook do LegalOS. O sistema confirma o Pix na API do Itaú e dá a baixa no lançamento, com auditoria.

## Segurança

| Camada | O que faz |
|---|---|
| Cofre | `client_id`, `client_secret`, `.crt` e `.key` ficam cifrados com `CERT_ENCRYPTION_KEY`, a mesma chave dos certificados digitais. Eles nunca voltam para a tela. `scripts/rotate-keys.ts` também os regrava. |
| Chamada ao Itaú | OAuth2 `client_credentials` + mTLS com o certificado do escritório. O token fica em cache na memória até perto de expirar. |
| Webhook, camada 1 | URL com segredo por escritório: `/api/webhooks/pix-itau/{orgId}/{segredo}`. O Itaú acrescenta `/pix`. O segredo é comparado em tempo constante. |
| Webhook, camada 2 (opcional) | mTLS validado no Caddy. O proxy só repassa para o app quem apresentou um certificado da cadeia do Itaú, e acrescenta `X-Legalos-Pix-Mtls`. Com `PIX_WEBHOOK_MTLS_SECRET` definido, o app recusa (401) quem chegar sem esse cabeçalho. |
| Webhook, camada 3 (sempre) | O corpo do aviso não é usado para baixar. Para cada `endToEndId` o sistema consulta `GET /pix/{e2eid}` no Itaú e usa o `txid` e o valor que vêm de lá. Um aviso forjado não dá baixa. |
| Idempotência | Índice único em `fee_pix_receipts.e2e_id`. Aviso repetido, avisos simultâneos e a conferência periódica geram uma baixa só. |
| Conferência | `/api/cron/pix-itau` roda a cada 15 min. Consulta `GET /cob/{txid}` das cobranças em aberto, dá baixa no que foi pago, marca vencido e cancelado, e limpa reservas presas. |
| Valor diferente | Se o lançamento já estava quitado ou cancelado, ou se o valor recebido difere do cobrado, o Pix fica registrado, nunca há baixa dupla e os administradores recebem um aviso. |

## O que o escritório precisa providenciar no Itaú

1. Acesso à **API Pix Recebimentos** pelo Portal do Desenvolvedor Itaú, com `client_id` e `client_secret`. Comece pelo sandbox, se o Itaú liberar.
2. O **certificado de produção** (`.crt`) e a **chave privada** (`.key`) em PEM, sem senha, emitidos pelo Itaú para essa credencial.
3. A **chave Pix** da conta PJ que recebe (CNPJ, e-mail, celular ou aleatória).
4. Os **endereços** de token e de API. Os de produção (`https://sts.itau.com.br/api/oauth/token` e `https://secure.api.itau/pix_recebimentos/v2`) foram confirmados pela collection Postman do escritório. O token do sandbox é `https://sts.rdhi.com.br/api/oauth/token`, mas a URL da API do sandbox ainda não foi confirmada. O padrão está na tela. O Itaú já trocou `secure.api.itau` por `secure.gateway.api.itau`, então, se o portal indicar outro endereço, use o campo "Avançado".
5. Para a camada 2 (mTLS no webhook): a **cadeia de certificados (CA)** que o Itaú usa ao chamar webhooks.

Tudo é cadastrado pela tela **Financeiro → Cobrança → Pix Itaú**, nunca por chat ou e-mail. Depois de salvar:
**Testar conexão** → **Registrar webhook no Itaú** → **Ligar**.

## Servidor (produção, `/opt/legalos`)

Depois do merge e do deploy aprovado (a migração `20270210000000_fee_pix_itau` roda no deploy):

```bash
sudo /opt/legalos/scripts/server/install-cron.sh
```

Esse comando agenda `cron-call.sh pix-itau` a cada 15 minutos.

### Webhook com mTLS no Caddy

**Sintoma de que falta:** "Registrar webhook no Itaú" demora e volta "Endpoint request timed out" (504). Ao registrar,
o Itaú testa o endereço com mTLS, e `legalossync.tech` não pede certificado de cliente (o navegador de quem usa o
sistema não pode receber esse pedido). A solução é um subdomínio só para o webhook.

#### Passo 1: subdomínio pedindo certificado (sem precisar da CA do Itaú)

Crie no DNS um registro **A** `pix` → `187.127.59.92`. Depois acrescente ao `/etc/caddy/Caddyfile`:

```
pix.legalossync.tech {
  tls {
    client_auth {
      mode require
    }
  }
  @pix path /api/webhooks/pix-itau/*
  handle @pix {
    reverse_proxy 127.0.0.1:3000
  }
  handle {
    respond 404
  }
}
```

```bash
echo "PIX_WEBHOOK_BASE_URL=https://pix.legalossync.tech" | sudo tee -a /opt/legalos/.env.production >/dev/null
```

```bash
sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
```

```bash
sudo bash -c 'source /opt/legalos/scripts/server/lib.sh && compose up -d app'
```

Na tela, clique em **Registrar webhook no Itaú**. Com `mode require`, o Caddy exige um certificado de cliente, mas não
confere quem o emitiu. A segurança continua no segredo do caminho e na confirmação de cada Pix na API do Itaú.

#### Passo 2 (opcional): conferir que o certificado é do Itaú

Quando tiver a cadeia de certificados que o Itaú usa nos avisos, salve-a em `/etc/caddy/itau-webhook-ca.pem` e troque
o bloco do passo 1 por este, que confere o emissor e marca a chamada para o app.

Gere o segredo do proxy e grave no `.env.production`:

```bash
echo "PIX_WEBHOOK_MTLS_SECRET=$(openssl rand -hex 24)" | sudo tee -a /opt/legalos/.env.production >/dev/null
```

Acrescente ao `/etc/caddy/Caddyfile` (troque `SEGREDO` pelo valor gerado acima):

```
pix.legalossync.tech {
  tls {
    client_auth {
      mode require_and_verify
      trusted_ca_cert_file /etc/caddy/itau-webhook-ca.pem
    }
  }
  @pix path /api/webhooks/pix-itau/*
  handle @pix {
    reverse_proxy 127.0.0.1:3000 {
      header_up X-Legalos-Pix-Mtls SEGREDO
    }
  }
  handle {
    respond 404
  }
}
```

No bloco do site principal (`legalossync.tech { ... }`), acrescente `request_header -X-Legalos-Pix-Mtls`. Assim ninguém
injeta o cabeçalho pelo domínio público. Depois recarregue o Caddy e reinicie o app:

```bash
sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
```

```bash
sudo bash -c 'source /opt/legalos/scripts/server/lib.sh && compose up -d app'
```

Na tela, clique em **Registrar webhook no Itaú** de novo: a URL passa a usar `pix.legalossync.tech`.

Sem a camada 2, o webhook continua seguro pela camada 3, porque nenhuma baixa acontece sem confirmação na API. Mas
algumas contas do Itaú exigem mTLS no webhook para aceitar o registro.

## Testes

`src/tests/integration/pix-itau.test.ts` roda contra `fake-itau-pix.ts`, um servidor HTTPS que **imita** o Itaú com
mTLS real (CA de teste, certificado de cliente). Ele não prova compatibilidade com o Itaú real. Antes de cobrar
clientes, valide no sandbox ou com um Pix de R$ 0,01 em produção.
