# API do LegalOS (v1)

API REST em JSON para ligar o LegalOS a outros sistemas (planilhas, automações, site do escritório). Base: `https://SEU-DOMINIO/api/v1`.

## Chaves de API

Crie em **Integrações → API do LegalOS** (exige permissão `integrations:manage` **e** 2FA ativo). O token aparece **uma única vez**; o banco guarda apenas o hash SHA-256. Formato: `lgos_<8 hex>_<43 caracteres>`.

- A chave **age como quem a criou**: mesmas permissões e mesmas regras de sigilo (processo sigiloso só aparece se o criador pode ver). Limitada aos acessos marcados.
- Para de funcionar se o criador for suspenso/removido, perder a permissão equivalente, ou se o escritório for suspenso.
- Validade opcional (30 dias a 2 anos); revogação imediata na tela. Até 20 chaves ativas por escritório. Criação e revogação são auditadas (sem o token).

Acessos de recursos: `cases:read`, `clients:read`, `deadlines:read`, `notices:read`, `notices:write`. Para o catálogo de ferramentas: `tools:read` e `tools:propose` (independentes). MCP usa `mcp:read` e `mcp:propose`. As ferramentas exigem também `ai:use` e a permissão específica do módulo.

## Autenticação, limites e erros

`Authorization: Bearer lgos_...`. Respostas sempre com `Cache-Control: no-store`.

- Limite: 120 requisições/minuto por chave; 30 tentativas inválidas/minuto por IP (estado em memória do processo — com várias instâncias, trocar por Redis).
- Erros: `{"error":{"code","message","fields?"}}` — `401 unauthorized`, `403 insufficient_scope`/`forbidden`, `404 not_found`, `409 conflict`, `422 validation_error`, `429 rate_limited` (com `Retry-After`), `500 internal_error` (com referência).
- Corpo de POST: `application/json`, objeto, até 256 KB.

## Paginação

Listas devolvem `{"data":[...],"nextCursor":"..."|null"}`, ordenadas do mais novo ao mais antigo. Parâmetros: `limit` (1–100, padrão 50) e `cursor` (o `nextCursor` anterior). Cursor por chave (data de criação + id): não repete nem perde itens quando surgem registros novos.

## Rotas

| Método e rota | Acesso | Filtros |
|---|---|---|
| `GET /me` | qualquer chave válida | — (devolve escritório e acessos efetivos; serve para testar a conexão) |
| `GET /cases`, `GET /cases/{id}` | `cases:read` | `status` (ACTIVE, SUSPENDED, ARCHIVED, CLOSED), `number` (CNJ exato) |
| `GET /clients`, `GET /clients/{id}` | `clients:read` | `status` (PROSPECT, ACTIVE, INACTIVE), `q` (parte do nome) |
| `GET /deadlines` | `deadlines:read` | `status` (DRAFT, VALIDATED, FULFILLED, CANCELED), `caseId`, `from`, `to` (AAAA-MM-DD, sobre o vencimento) |
| `GET /notices`, `GET /notices/{id}` | `notices:read` | `status` (NEW, DISTRIBUTED, PROCESSED, DISCARDED), `caseId` (a lista não traz o teor; o detalhe traz `content`) |
| `POST /notices` | `notices:write` | corpo abaixo |

As rotas de recursos acima são um conjunto REST direto e limitado. O catálogo de ferramentas possui consultas e propostas adicionais sob as permissões próprias de cada módulo. Datas puras vão como `AAAA-MM-DD`; instantes em ISO 8601 (UTC).

### POST /notices

```json
{
  "title": "Intimação para manifestação",
  "content": "Fica intimada a parte...",
  "kind": "INTIMACAO",
  "caseNumber": "0000001-02.2024.8.05.0001",
  "court": "TJBA",
  "publishedAt": "2026-10-16",
  "receivedAt": "2026-10-17",
  "externalId": "erp-123"
}
```

Obrigatórios: `title`, `content`. `kind`: INTIMACAO (padrão), CITACAO, DESPACHO, DECISAO, SENTENCA, OUTRO. `caseNumber` precisa ter dígito verificador CNJ válido; se o processo existir (e for visível ao criador), a intimação é vinculada automaticamente. `receivedAt` padrão: hoje no fuso do escritório. `externalId` torna o envio **idempotente**: repetir devolve a mesma intimação (`200`, `created:false`); a primeira vez devolve `201`. A intimação entra na caixa de entrada com origem "importada" e dispara as automações de "intimação recebida", como qualquer outra.

### Exemplo

```bash
curl -H "Authorization: Bearer $LEGALOS_KEY" "https://SEU-DOMINIO/api/v1/cases?status=ACTIVE&limit=20"
```

## Catálogo de ferramentas compartilhado

Para documentação detalhada, exemplos REST/n8n/MCP e limites, veja [API expandida](api-expandida.md). A lista executável de ferramentas e os esquemas autorizados para cada chave são publicados pelo catálogo autenticado e pelo OpenAPI.

- `GET /api/v1/tools` descobre as ferramentas autorizadas para a chave.
- `POST /api/v1/tools/{name}` executa uma consulta ou registra uma proposta. Corpo: argumentos JSON diretamente.
- `GET /api/v1/openapi` publica o contrato OpenAPI gerado.
- Propostas de alteração exigem aprovação humana no LegalOS; a rota de ferramenta não grava a alteração diretamente.
- Webhooks: veja a seção abaixo.
- Sem versionamento além do prefixo `/v1`; mudanças que quebrem contrato irão para `/v2`.

## Webhooks

Em **Integrações → Webhooks** (permissão `integrations:manage`, 2FA para criar/remover) cadastre um endereço `https://` e os eventos desejados. O LegalOS faz `POST` em JSON nesse endereço quando o evento acontece.

Eventos: `notice.created` (intimação registrada, inclusive via API/DJEN/MNI; duplicatas não geram aviso), `case.created`, `deadline.created`, e `ping` (botão "Enviar teste").

Corpo (carga mínima: só identificadores — busque os detalhes pela API com uma chave; processo sigiloso continua protegido por lá):

```json
{ "id": "evento-uuid", "type": "notice.created", "createdAt": "2026-10-18T12:00:00.000Z",
  "data": { "noticeId": "…", "caseId": "…|null", "source": "MANUAL" } }
```

Cabeçalhos: `X-LegalOS-Event`, `X-LegalOS-Delivery` (id da entrega; use para deduplicar) e `X-LegalOS-Signature: t=<unix>,v1=<hex>`, onde `v1 = HMAC-SHA256(segredo, "<t>.<corpo bruto>")`. O segredo (`whsec_…`) aparece **uma vez**, na criação. O receptor deve (1) recalcular o HMAC sobre o corpo bruto, comparando em tempo constante; (2) recusar `t` com mais de 5 minutos; (3) responder `2xx` em até 10 s. Depois de trocar o segredo, por 24 h o cabeçalho traz dois `v1` (antigo e novo): aceite a entrega se **qualquer um** conferir.

```js
const crypto = require("crypto");
function valid(secret, rawBody, header) {
  const t = /t=(\d+)/.exec(header)?.[1], v1 = /v1=([0-9a-f]+)/.exec(header)?.[1];
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const mac = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return mac.length === v1.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(v1));
}
```

Entrega e repetição: não há processo em segundo plano; um agendador deve chamar **a cada minuto** `POST /api/cron/webhooks` com `Authorization: Bearer $CRON_SECRET` (ex.: `* * * * * curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://SEU-DOMINIO/api/cron/webhooks`). Falhou? Novas tentativas após 1 min, 5 min, 30 min, 2 h e 6 h (6 no total); depois fica "Falhou" e pode ser reenviada na tela. Após 30 falhas seguidas o webhook é desligado automaticamente (religue na tela). A ordem de chegada **não é garantida** e pode haver entrega repetida: deduplique por `X-LegalOS-Delivery`/`id`. Histórico mantido por 30 dias.

Segurança: só https, nome de domínio público (IP, localhost e `.internal` recusados no cadastro; o DNS é revalidado a cada conexão contra rede interna), redirecionamentos não são seguidos, TLS sempre verificado.

## Ferramentas compartilhadas com RUTE e MCP (expansão)

Crie uma chave com `tools:read` e/ou `tools:propose` em Integrações. A permissão de cada módulo continua sendo exigida; estes escopos não concedem acesso MCP. Habilite o acesso externo da RUTE e o consentimento correspondente. A parada de emergência interrompe ferramentas externas.

- `GET /api/v1/tools`: catálogo de ferramentas autorizado à chave, com nomes, descrições e esquemas de entrada.
- `POST /api/v1/tools/{name}`: envie os argumentos diretamente no objeto JSON. Resultado: `{ data, meta: { tool, truncated } }`. Se exceder o limite, `data` é nulo e `meta.content` traz o texto limitado; refine a consulta. Não trate listas limitadas como exportação completa.
- `GET /api/v1/openapi`: contrato OpenAPI 3.1 autenticado, com ferramentas filtradas pelos escopos e permissões da chave.

Exemplo sem dados pessoais:

```bash
curl -H "Authorization: Bearer $LEGALOS_KEY" \
  -H 'Content-Type: application/json' \
  -d '{}' \
  https://SEU-DOMINIO/api/v1/tools/indicadores_escritorio
```

As quinze ferramentas `propor_*` apenas registram uma proposta pendente de decisão humana no LegalOS. A origem é registrada como API; nenhuma delas envia mensagem ao cliente ou protocola no tribunal. Esta API de ferramentas não depende de chave Gemini/Claude/OpenAI, pois a aplicação externa pode chamar diretamente o serviço autorizado.

Catálogo completo, limites e cobertura por módulo: [Inventário de RUTE, REST e MCP](inventario-api-mcp.md).


O catálogo de ferramentas é compartilhado por RUTE, MCP e REST. Além das consultas, há ações propostas sujeitas às permissões configuradas e, quando aplicável, à confirmação humana. `capacidades`, `listar_propostas` e `ver_proposta` permitem descobrir e acompanhar operações. Consulte o catálogo autenticado para ver as ferramentas e os esquemas disponíveis à chave atual.


### Chave obrigatória nas ferramentas externas de escrita

Ferramentas de proposta e execução exigem `Idempotency-Key` na REST e `arguments.idempotencyKey` no MCP. Reenvie a mesma chave com os mesmos argumentos; uma nova chave representa uma nova operação. Consultas dispensam chave. Consulte os contratos atualizados e a seção de idempotência em [rute-function-calling.md](./rute-function-calling.md).

## Repetir com segurança

Em qualquer `POST`, envie `Idempotency-Key: <até 100 caracteres, única por operação>`. Se o mesmo pedido for repetido com a mesma chave em até 24 h, a resposta guardada volta com `Idempotency-Replayed: true` e nada é criado de novo. A mesma chave com pedido diferente responde `422`; pedido ainda em andamento, `409`.
