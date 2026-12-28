import { createHash, randomBytes, randomUUID, X509Certificate, createPrivateKey } from "node:crypto";
import https from "node:https";
import { gunzipSync, inflateSync } from "node:zlib";

/**
 * Cliente da API Pix do Itaú (Recebimentos Pix v2, padrão Bacen): OAuth2 client_credentials + mTLS com o certificado
 * emitido pelo Itaú para o escritório. Só fala com o Itaú; não toca no banco.
 *
 * Produção (token e API) confirmada pela collection Postman do escritório. Endereços: o Itaú já mudou domínios (secure.api.itau → secure.gateway.api.itau). Os padrões abaixo podem ser
 * trocados por escritório na tela (campo "Avançado"), conforme o que o Portal do Desenvolvedor Itaú mostrar.
 */
export const ITAU_URLS = {
  prod: { token: "https://sts.itau.com.br/api/oauth/token", api: "https://secure.api.itau/pix_recebimentos/v2" },
  // token do sandbox conforme a collection Postman do escritório; a URL da API do sandbox ainda não foi confirmada
  sandbox: { token: "https://sts.rdhi.com.br/api/oauth/token", api: "https://devportal.itau.com.br/sandboxapi/pix_recebimentos_ext_v2/v2" },
} as const;

export type ItauPixConfig = {
  clientId: string;
  clientSecret: string;
  certPem: string | null;
  keyPem: string | null;
  tokenUrl: string;
  apiUrl: string;
  /** Só para testes (servidor simulado com certificado próprio). Em produção vale a cadeia pública do sistema. */
  ca?: string;
};

export class ItauPixError extends Error {
  constructor(message: string, readonly status: number, readonly detail?: unknown) {
    super(message);
    this.name = "ItauPixError";
  }
}

export type CobStatus = "ATIVA" | "CONCLUIDA" | "REMOVIDA_PELO_USUARIO_RECEBEDOR" | "REMOVIDA_PELO_PSP";
export type PixRecebido = { endToEndId: string; txid?: string; valor: string; horario: string; chave?: string };
export type CobResponse = {
  txid: string;
  status: CobStatus;
  revisao?: number;
  location?: string;
  loc?: { location?: string };
  pixCopiaECola?: string;
  calendario?: { criacao?: string; expiracao?: number; dataDeVencimento?: string; validadeAposVencimento?: number };
  valor?: { original?: string };
  pix?: PixRecebido[];
};

type HttpRes = { status: number; json: unknown; text: string };
const TIMEOUT_MS = 20_000;

function request(cfg: ItauPixConfig, url: string, init: { method: string; headers: Record<string, string>; body?: string; maxBytes?: number }): Promise<HttpRes> {
  const u = new URL(url);
  if (u.protocol !== "https:") return Promise.reject(new ItauPixError("A API Pix do Itaú só aceita HTTPS.", 0));
  return new Promise((resolve, reject) => {
    const req = https.request(
      u,
      {
        method: init.method,
        headers: { accept: "application/json", ...init.headers, ...(init.body !== undefined ? { "content-length": String(Buffer.byteLength(init.body)) } : {}) },
        ...(cfg.certPem && cfg.keyPem ? { cert: cfg.certPem, key: cfg.keyPem } : {}),
        ...(cfg.ca ? { ca: cfg.ca } : {}),
        rejectUnauthorized: true,
        timeout: TIMEOUT_MS,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > (init.maxBytes ?? 2 * 1024 * 1024)) req.destroy(new Error("Resposta grande demais."));
          else chunks.push(c);
        });
        res.on("end", () => {
          let buf = Buffer.concat(chunks);
          const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
          try {
            if (encoding === "gzip") buf = gunzipSync(buf, { maxOutputLength: 64 * 1024 * 1024 });
            else if (encoding === "deflate") buf = inflateSync(buf, { maxOutputLength: 64 * 1024 * 1024 });
          } catch { reject(new ItauPixError("Resposta do Itaú compactada e ilegível.", 0)); return; }
          const text = buf.toString("utf8");
          let json: unknown = null;
          try { json = text ? JSON.parse(text) : null; } catch { json = null; }
          resolve({ status: res.statusCode ?? 0, json, text });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("O Itaú demorou demais para responder.")));
    req.on("error", (e) => reject(new ItauPixError(tlsMessage(e), 0)));
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}

function tlsMessage(e: Error & { code?: string }): string {
  if (e.code === "ECONNREFUSED" || e.code === "ENOTFOUND" || e.code === "EAI_AGAIN") return "Não foi possível conectar à API do Itaú (endereço inacessível).";
  if (/certificate|SSL|TLS|handshake|alert/i.test(`${e.code ?? ""} ${e.message}`)) return "O Itaú recusou a conexão segura (mTLS). Confira o certificado .crt e a chave .key emitidos pelo Itaú.";
  return `Falha de comunicação com o Itaú: ${e.message}`;
}

/** Mensagem amigável a partir do erro padrão Bacen ({title, detail, violacoes}) ou do OAuth ({error_description}). */
function errorFrom(res: HttpRes, what: string): ItauPixError {
  // boleto (cobrança) responde {codigo, mensagem, campos:[{campo, mensagem}]}
  const j = (res.json ?? {}) as { title?: string; detail?: string; error_description?: string; message?: string; mensagem?: string; violacoes?: { razao?: string; propriedade?: string }[]; campos?: { campo?: string; mensagem?: string }[] };
  const v = [...(j.violacoes ?? []).map((x) => [x.propriedade, x.razao]), ...(Array.isArray(j.campos) ? j.campos : []).map((x) => [x.campo, x.mensagem])].map((p) => p.filter(Boolean).join(": ")).filter(Boolean).join("; ");
  const base = j.detail ?? j.error_description ?? j.title ?? j.message ?? j.mensagem ?? `HTTP ${res.status}`;
  if (res.status === 401 || res.status === 403) return new ItauPixError(`O Itaú recusou as credenciais (${what}): ${base}. Confira client_id, client_secret e o certificado.`, res.status, j);
  return new ItauPixError(`${what}: ${base}${v ? ` (${v})` : ""}`.slice(0, 500), res.status, j);
}

// ---------------- token (cache em memória por credencial) ----------------
const tokens = new Map<string, { token: string; until: number }>();
const tokenKey = (cfg: ItauPixConfig) => createHash("sha256").update(`${cfg.tokenUrl}\n${cfg.clientId}\n${cfg.clientSecret}`).digest("hex");
export function __clearItauTokenCache() { tokens.clear(); }

export async function getToken(cfg: ItauPixConfig, opts: { fresh?: boolean } = {}): Promise<string> {
  const k = tokenKey(cfg);
  const hit = tokens.get(k);
  if (!opts.fresh && hit && hit.until > Date.now()) return hit.token;
  const body = new URLSearchParams({ grant_type: "client_credentials", client_id: cfg.clientId, client_secret: cfg.clientSecret }).toString();
  const res = await request(cfg, cfg.tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-itau-correlationID": randomUUID() }, body });
  const j = res.json as { access_token?: string; expires_in?: number } | null;
  if (res.status < 200 || res.status >= 300 || !j?.access_token) throw errorFrom(res, "Token do Itaú");
  const ttl = Math.max(60, Number(j.expires_in ?? 300) - 60) * 1000;
  tokens.set(k, { token: j.access_token, until: Date.now() + ttl });
  return j.access_token;
}

/**
 * `bare`: só Authorization + Content-Type, sem os cabeçalhos x-itau-*. As rotas de webhook são chamadas assim na
 * collection Postman do escritório (cabeçalhos x-itau-apikey/correlationID desligados); com eles o Itaú respondeu 503.
 */
async function api(cfg: ItauPixConfig, method: string, path: string, body?: unknown, what = "API Pix do Itaú", opts: { bare?: boolean; base?: string; headers?: Record<string, string>; maxBytes?: number } = {}): Promise<HttpRes> {
  const call = async (fresh: boolean) => {
    const token = await getToken(cfg, { fresh });
    return request(cfg, `${(opts.base ?? cfg.apiUrl).replace(/\/+$/, "")}${path}`, {
      method,
      headers: opts.bare
        ? { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }
        : { authorization: `Bearer ${token}`, "x-itau-apikey": cfg.clientId, "x-itau-correlationID": randomUUID(), ...(body !== undefined ? { "content-type": "application/json; charset=utf-8" } : {}), ...opts.headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      maxBytes: opts.maxBytes,
    });
  };
  let res = await call(false);
  if (res.status === 401) res = await call(true); // token pode ter expirado antes do previsto
  if (res.status >= 400) throw errorFrom(res, what);
  return res;
}

// ---------------- cobranças ----------------
/** txid do padrão Bacen: 26 a 35 caracteres [a-zA-Z0-9]. */
export function newTxid(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(32);
  let s = "LOS";
  for (const b of bytes) if (s.length < 32) s += alphabet[b % alphabet.length];
  return s;
}
export const isTxid = (s: string) => /^[a-zA-Z0-9]{26,35}$/.test(s);
const enc = encodeURIComponent;

export type Devedor = { nome: string; cpf?: string; cnpj?: string };

export async function createCob(cfg: ItauPixConfig, txid: string, i: { chave: string; valor: string; expiracao: number; devedor?: Devedor; solicitacao?: string }): Promise<CobResponse> {
  const body = { calendario: { expiracao: i.expiracao }, ...(i.devedor ? { devedor: i.devedor } : {}), valor: { original: i.valor }, chave: i.chave, ...(i.solicitacao ? { solicitacaoPagador: i.solicitacao.slice(0, 140) } : {}) };
  return (await api(cfg, "PUT", `/cob/${enc(txid)}`, body, "Criar cobrança Pix")).json as CobResponse;
}

export async function createCobv(cfg: ItauPixConfig, txid: string, i: { chave: string; valor: string; vencimento: string; validadeAposVencimento: number; devedor: Devedor; solicitacao?: string }): Promise<CobResponse> {
  const body = { calendario: { dataDeVencimento: i.vencimento, validadeAposVencimento: i.validadeAposVencimento }, devedor: i.devedor, valor: { original: i.valor }, chave: i.chave, ...(i.solicitacao ? { solicitacaoPagador: i.solicitacao.slice(0, 140) } : {}) };
  return (await api(cfg, "PUT", `/cobv/${enc(txid)}`, body, "Criar cobrança Pix com vencimento")).json as CobResponse;
}

export async function getCob(cfg: ItauPixConfig, kind: "COB" | "COBV", txid: string): Promise<CobResponse> {
  return (await api(cfg, "GET", `/${kind === "COB" ? "cob" : "cobv"}/${enc(txid)}`, undefined, "Consultar cobrança Pix")).json as CobResponse;
}

export async function removeCob(cfg: ItauPixConfig, kind: "COB" | "COBV", txid: string): Promise<void> {
  await api(cfg, "PATCH", `/${kind === "COB" ? "cob" : "cobv"}/${enc(txid)}`, { status: "REMOVIDA_PELO_USUARIO_RECEBEDOR" }, "Cancelar cobrança Pix");
}

/** QR do Itaú (extensão própria): `emv` = copia e cola. Usado só se a cobrança não vier com `pixCopiaECola`. */
export async function getCobQr(cfg: ItauPixConfig, kind: "COB" | "COBV", txid: string): Promise<{ emv?: string; imagem_base64?: string }> {
  return (await api(cfg, "GET", `/${kind === "COB" ? "cob" : "cobv"}/${enc(txid)}/qrcode`, undefined, "QR Code da cobrança")).json as { emv?: string };
}

export async function getPix(cfg: ItauPixConfig, e2eid: string): Promise<PixRecebido> {
  return (await api(cfg, "GET", `/pix/${enc(e2eid)}`, undefined, "Consultar Pix recebido")).json as PixRecebido;
}

export async function putWebhook(cfg: ItauPixConfig, chave: string, webhookUrl: string): Promise<void> {
  await api(cfg, "PUT", `/webhook/${enc(chave)}`, { webhookUrl }, "Registrar webhook no Itaú", { bare: true });
}

export async function getWebhook(cfg: ItauPixConfig, chave: string): Promise<{ webhookUrl?: string } | null> {
  try {
    return (await api(cfg, "GET", `/webhook/${enc(chave)}`, undefined, "Consultar webhook", { bare: true })).json as { webhookUrl?: string };
  } catch (e) {
    if (e instanceof ItauPixError && e.status === 404) return null;
    throw e;
  }
}

// ---------------- boleto com Pix (bolecode) ----------------
/**
 * Endereços do boleto Itaú. Mesmo token e mesmo certificado do Pix; o produto "Boleto com Pix" precisa estar
 * liberado para o client_id do escritório. Conferidos em integrações públicas (o portal do Itaú exige login);
 * podem ser trocados por escritório na tela ("Avançado"), como os do Pix.
 * - emissão: POST {bolecode}/boletos_pix
 * - consulta: GET {consulta}/boletos?id_beneficiario&codigo_carteira&nosso_numero&view=specific
 * - baixa: PATCH {cobranca}/boletos/{id_beneficiario+carteira+nosso_numero}/baixa
 */
export const ITAU_BOLETO_URLS = {
  prod: { bolecode: "https://secure.api.itau/pix_recebimentos_conciliacoes/v2", consulta: "https://secure.api.cloud.itau.com.br/boletoscash/v2", cobranca: "https://api.itau.com.br/cash_management/v2" },
  sandbox: { bolecode: "https://devportal.itau.com.br/sandboxapi/pix_recebimentos_conciliacoes_ext_v2/v2", consulta: "https://devportal.itau.com.br/sandboxapi/boletoscash_ext_v2/v2", cobranca: "https://devportal.itau.com.br/sandboxapi/cash_management_ext_v2/v2" },
} as const;
export type BoletoUrls = { bolecode: string; consulta: string; cobranca: string };

/** Valor no formato do Itaú: 17 dígitos, centavos sem vírgula (R$ 1.250,00 → "00000000000125000"). */
export const itauValue = (cents: bigint) => cents.toString().padStart(17, "0");
/** Percentual no formato do Itaú: 12 dígitos, 5 casas (2% → "000000200000"). */
export const itauPercent = (pct: number) => String(Math.round(pct * 100_000)).padStart(12, "0");
/** Texto aceito pelo Itaú: sem acento nem símbolo, cortado no limite. */
export const itauText = (s: string | null | undefined, max: number) =>
  String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 .,\-/&]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

export type BolecodePayer = { name: string; document: string; street: string; district: string; city: string; state: string; zip: string };
export type BolecodeInput = {
  stage: "simulacao" | "efetivacao";
  beneficiaryId: string; // agência (4) + conta (7) + DAC (1)
  wallet: string; // carteira, normalmente 109
  ourNumber: string; // 8 dígitos
  yourNumber: string; // referência nossa (até 10)
  valueCents: bigint;
  issueDate: string; // aaaa-mm-dd
  dueDate: string; // aaaa-mm-dd
  pixKey: string;
  payer: BolecodePayer;
  finePct: number; // multa após o vencimento
  interestPctMonth: number; // juros ao mês
  message?: string;
};

export function bolecodeBody(i: BolecodeInput) {
  const doc = i.payer.document.replace(/\D/g, "");
  const pj = doc.length === 14;
  const msg = itauText(i.message, 80);
  return {
    etapa_processo_boleto: i.stage,
    codigo_canal_operacao: "API",
    beneficiario: { id_beneficiario: i.beneficiaryId },
    dado_boleto: {
      descricao_instrumento_cobranca: "boleto_pix",
      tipo_boleto: "a vista",
      codigo_carteira: i.wallet,
      valor_total_titulo: itauValue(i.valueCents),
      codigo_especie: "01",
      data_emissao: i.issueDate,
      pagador: {
        pessoa: {
          nome_pessoa: itauText(i.payer.name, 50),
          tipo_pessoa: pj ? { codigo_tipo_pessoa: "J", numero_cadastro_nacional_pessoa_juridica: doc } : { codigo_tipo_pessoa: "F", numero_cadastro_pessoa_fisica: doc },
        },
        endereco: {
          nome_logradouro: itauText(i.payer.street, 45),
          nome_bairro: itauText(i.payer.district, 15),
          nome_cidade: itauText(i.payer.city, 20),
          sigla_UF: i.payer.state.trim().toUpperCase(),
          numero_CEP: i.payer.zip.replace(/\D/g, ""),
        },
      },
      dados_individuais_boleto: [{ numero_nosso_numero: i.ourNumber, data_vencimento: i.dueDate, valor_titulo: itauValue(i.valueCents), texto_seu_numero: itauText(i.yourNumber, 10) }],
      ...(i.finePct > 0 ? { multa: { codigo_tipo_multa: "02", quantidade_dias_multa: 1, percentual_multa: itauPercent(i.finePct) } } : {}),
      ...(i.interestPctMonth > 0 ? { juros: { codigo_tipo_juros: "90", quantidade_dias_juros: 1, percentual_juros: itauPercent(i.interestPctMonth) } } : {}),
      recebimento_divergente: { codigo_tipo_autorizacao: "03" },
      ...(msg ? { lista_mensagem_cobranca: [{ mensagem: msg }] } : {}),
    },
    dados_qrcode: { chave: i.pixKey },
  };
}

/** Procura a primeira ocorrência de uma das chaves em qualquer nível (o Itaú embrulha em `data`, às vezes em lista). */
export function findKey(obj: unknown, ...keys: string[]): unknown {
  const seen = new Set<unknown>();
  const walk = (v: unknown, depth: number): unknown => {
    if (!v || typeof v !== "object" || depth > 8 || seen.has(v)) return undefined;
    seen.add(v);
    if (!Array.isArray(v)) for (const k of keys) { const x = (v as Record<string, unknown>)[k]; if (x !== undefined && x !== null && x !== "") return x; }
    for (const x of Array.isArray(v) ? v : Object.values(v)) { const r = walk(x, depth + 1); if (r !== undefined) return r; }
    return undefined;
  };
  return walk(obj, 0);
}
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : null);

export type BolecodeResult = { line: string | null; barcode: string | null; ourNumber: string | null; boletoId: string | null; txid: string | null; emv: string | null; accepted: boolean };

export function readBolecode(json: unknown): BolecodeResult {
  const line = str(findKey(json, "numero_linha_digitavel", "linha_digitavel"))?.replace(/\D/g, "") || null;
  const barcode = str(findKey(json, "codigo_barras"))?.replace(/\D/g, "") || null;
  return {
    line,
    barcode,
    ourNumber: str(findKey(json, "numero_nosso_numero")),
    boletoId: str(findKey(json, "id_boleto_individual", "id_boleto")),
    txid: str(findKey(json, "txid", "txId")),
    emv: str(findKey(json, "emv", "pixCopiaECola", "copia_e_cola"))?.trim() || null,
    accepted: !!json,
  };
}

export async function createBolecode(cfg: ItauPixConfig, urls: BoletoUrls, input: BolecodeInput): Promise<{ status: number; result: BolecodeResult; raw: unknown }> {
  const res = await api(cfg, "POST", "/boletos_pix", bolecodeBody(input), input.stage === "simulacao" ? "Simulação do boleto no Itaú" : "Emitir boleto no Itaú", { base: urls.bolecode });
  return { status: res.status, result: readBolecode(res.json), raw: res.json };
}

export type BoletoSituation = { found: boolean; status: string; paid: boolean; writtenOff: boolean; paidCents: bigint | null; paidOn: string | null; line: string | null; barcode: string | null };

/** "R$ 1.250,00", "1250.00", "00000000000125000" → centavos. */
export function itauAmountToCents(v: unknown): bigint | null {
  if (v === undefined || v === null || v === "") return null;
  const s = String(v).trim();
  if (/^\d{17}$/.test(s)) return BigInt(s);
  const n = Number(s.replace(/[^\d,.-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  return Number.isFinite(n) ? BigInt(Math.round(n * 100)) : null;
}

export async function queryBoleto(cfg: ItauPixConfig, urls: BoletoUrls, q: { beneficiaryId: string; wallet: string; ourNumber: string }): Promise<BoletoSituation> {
  const qs = new URLSearchParams({ id_beneficiario: q.beneficiaryId, codigo_carteira: q.wallet, nosso_numero: q.ourNumber, view: "specific" });
  let res: HttpRes;
  try {
    res = await api(cfg, "GET", `/boletos?${qs}`, undefined, "Consultar boleto no Itaú", { base: urls.consulta });
  } catch (e) {
    if (e instanceof ItauPixError && e.status === 404) return { found: false, status: "", paid: false, writtenOff: false, paidCents: null, paidOn: null, line: null, barcode: null };
    throw e;
  }
  const list = findKey(res.json, "data");
  if (Array.isArray(list) && list.length === 0) return { found: false, status: "", paid: false, writtenOff: false, paidCents: null, paidOn: null, line: null, barcode: null };
  const status = (str(findKey(res.json, "situacao_geral_boleto", "status_boleto", "situacao")) ?? "").toUpperCase();
  const paid = /PAG|LIQUID/.test(status);
  const paidOn = str(findKey(res.json, "data_inclusao_pagamento", "data_pagamento", "data_credito"));
  return {
    found: true,
    status,
    paid,
    writtenOff: !paid && /BAIX/.test(status),
    paidCents: paid ? itauAmountToCents(findKey(res.json, "valor_pago_total_cobranca", "valor_pago", "valor_liquido_creditado")) : null,
    paidOn: paidOn && /^\d{4}-\d{2}-\d{2}/.test(paidOn) ? paidOn.slice(0, 10) : null,
    line: str(findKey(res.json, "numero_linha_digitavel", "linha_digitavel"))?.replace(/\D/g, "") || null,
    barcode: str(findKey(res.json, "codigo_barras"))?.replace(/\D/g, "") || null,
  };
}

/** Baixa (cancelamento) do boleto no Itaú. id = id_beneficiario + carteira + nosso número. */
export async function writeOffBoleto(cfg: ItauPixConfig, urls: BoletoUrls, q: { beneficiaryId: string; wallet: string; ourNumber: string }): Promise<void> {
  await api(cfg, "PATCH", `/boletos/${enc(`${q.beneficiaryId}${q.wallet}${q.ourNumber}`)}/baixa`, {}, "Baixar boleto no Itaú", { base: urls.cobranca });
}

// ---------------- extrato da conta corrente ----------------
/**
 * Extrato (account-statement v1), como na collection Postman do escritório:
 * GET {base}/statements/{agência 4 + conta 8}?type=current_account&start_date&end_date&page&page_size,
 * com x-itau-apikey, x-itau-correlationID e Accept-Encoding: gzip. Credenciais próprias (client_id do extrato).
 * O formato da resposta não está documentado publicamente: a leitura abaixo é tolerante e diz quais campos viu.
 */
export const ITAU_STATEMENT_URL = "https://account-statement.api.itau.com/account-statement/v1";

export async function fetchStatementPage(cfg: ItauPixConfig, q: { accountKey: string; start: string; end: string; page: number; pageSize: number }): Promise<unknown> {
  const qs = new URLSearchParams({ type: "current_account", start_date: q.start, page_size: String(q.pageSize), end_date: q.end, page: String(q.page) });
  const res = await api(cfg, "GET", `/statements/${enc(q.accountKey)}?${qs}`, undefined, "Extrato do Itaú", { headers: { "accept-encoding": "gzip" }, maxBytes: 16 * 1024 * 1024 });
  return res.json;
}

export type StatementItem = { id: string | null; date: string; cents: bigint; credit: boolean; description: string };
export type StatementPage = { items: StatementItem[]; total: number; skipped: number; fieldsSeen: string[]; hasMore: boolean | null; totalPages: number | null };

const pickKey = (o: Record<string, unknown>, keys: string[]) => {
  for (const k of keys) {
    const hit = Object.keys(o).find((x) => x.toLowerCase() === k.toLowerCase());
    if (hit !== undefined && o[hit] !== null && o[hit] !== undefined && o[hit] !== "") return o[hit];
  }
  return undefined;
};
const DATE_KEYS = ["transaction_date", "posting_date", "booking_date", "accounting_date", "entry_date", "release_date", "data_lancamento", "data_movimento", "data_transacao", "dataLancamento", "date", "data"];
const AMOUNT_KEYS = ["amount", "transaction_amount", "value", "valor_lancamento", "valor", "amount_value"];
const DIR_KEYS = ["credit_debit_type", "credit_debit_indicator", "creditDebitType", "credit_debit", "indicator", "nature", "natureza", "operation_type", "tipo_operacao", "tipo_lancamento", "sinal", "type", "tipo"];
const DESC_KEYS = ["description", "descricao", "transaction_description", "history", "historico", "name", "nome", "details", "detalhe"];
const COMPL_KEYS = ["complement", "complemento", "additional_info", "informacao_complementar", "counterpart_name", "nome_contraparte"];
const ID_KEYS = ["transaction_id", "transactionId", "id", "identifier", "transaction_code", "document_number", "numero_documento", "codigo"];

function toYmd(v: unknown): string | null {
  const s = String(v ?? "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
function directionOf(v: unknown): boolean | null {
  const s = String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toUpperCase();
  if (!s) return null;
  if (/^(C|CR|CREDIT|CREDITO|ENTRADA|IN|INFLOW|\+)$/.test(s) || /^CREDIT/.test(s)) return true;
  if (/^(D|DB|DEBIT|DEBITO|SAIDA|OUT|OUTFLOW|-)$/.test(s) || /^DEBIT/.test(s)) return false;
  return null;
}

/** A maior lista de objetos da resposta (o Itaú embrulha em data/transactions/lancamentos, às vezes com níveis). */
function largestObjectArray(v: unknown, depth = 0): Record<string, unknown>[] {
  if (!v || typeof v !== "object" || depth > 6) return [];
  let best: Record<string, unknown>[] = [];
  if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === "object" && !Array.isArray(x))) best = v as Record<string, unknown>[];
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const r = largestObjectArray(x, depth + 1);
    if (r.length > best.length) best = r;
  }
  return best;
}

export function readStatementPage(json: unknown): StatementPage {
  const rows = largestObjectArray(json);
  const fieldsSeen = [...new Set(rows.slice(0, 20).flatMap((r) => Object.keys(r)))].sort();
  const items: StatementItem[] = [];
  let skipped = 0;
  for (const r of rows) {
    const date = toYmd(pickKey(r, DATE_KEYS));
    let amt = pickKey(r, AMOUNT_KEYS);
    if (amt && typeof amt === "object") amt = pickKey(amt as Record<string, unknown>, ["value", "amount", "valor"]);
    const cents = itauAmountToCents(amt);
    const desc = String(pickKey(r, DESC_KEYS) ?? "").trim();
    const compl = String(pickKey(r, COMPL_KEYS) ?? "").trim();
    const kind = String(pickKey(r, ["category", "categoria", "entry_type", "record_type"]) ?? "");
    // linhas de saldo não são movimento
    if (/^SALDO|^SDO\b|BALANCE/i.test(desc) || /BALANCE|SALDO/i.test(kind)) { skipped++; continue; }
    if (!date || cents === null || cents === 0n) { skipped++; continue; }
    const dir = directionOf(pickKey(r, DIR_KEYS));
    const credit = dir ?? cents > 0n;
    const id = pickKey(r, ID_KEYS);
    items.push({ id: id === undefined ? null : String(id).slice(0, 120), date, cents: cents < 0n ? -cents : cents, credit, description: [desc, compl].filter(Boolean).join(" · ").slice(0, 300) || "Lançamento Itaú" });
  }
  const meta = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  const pag = (findKey(meta, "pagination", "paginacao", "page_info", "meta") ?? {}) as Record<string, unknown>;
  const totalPagesRaw = Number(pickKey(pag, ["total_pages", "totalPages", "total_paginas"]));
  const next = pickKey(pag, ["has_next", "hasNext", "has_next_page", "next", "next_page", "proxima_pagina"]);
  const hasMore: boolean | null = next === undefined ? null : typeof next === "boolean" ? next : !!next;
  const totalPages = Number.isFinite(totalPagesRaw) && totalPagesRaw > 0 ? totalPagesRaw : null;
  return { items, total: rows.length, skipped, fieldsSeen, hasMore, totalPages };
}

// ---------------- certificado ----------------
export type CertInfo = { subject: string; notAfter: Date };

/** Confere o par .crt/.key (PEM) do Itaú: formato, validade e se a chave corresponde ao certificado. Nunca devolve a chave. */
export function inspectCertPair(certPem: string, keyPem: string): CertInfo {
  let x: X509Certificate;
  try { x = new X509Certificate(certPem); } catch { throw new Error("O certificado (.crt) não está no formato PEM esperado (-----BEGIN CERTIFICATE-----)."); }
  let key;
  try { key = createPrivateKey(keyPem); } catch { throw new Error("A chave privada (.key) não está no formato PEM esperado ou está protegida por senha."); }
  if (!x.checkPrivateKey(key)) throw new Error("A chave privada (.key) não corresponde ao certificado (.crt).");
  const notAfter = new Date(x.validTo);
  if (notAfter.getTime() < Date.now()) throw new Error("O certificado do Itaú está vencido. Gere um novo no Portal do Desenvolvedor.");
  return { subject: x.subject.replace(/\n/g, ", ").slice(0, 300), notAfter };
}
