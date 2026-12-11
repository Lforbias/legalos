import { createHash, randomBytes, randomUUID, X509Certificate, createPrivateKey } from "node:crypto";
import https from "node:https";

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

function request(cfg: ItauPixConfig, url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<HttpRes> {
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
          if (size > 2 * 1024 * 1024) req.destroy(new Error("Resposta grande demais."));
          else chunks.push(c);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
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
  const j = (res.json ?? {}) as { title?: string; detail?: string; error_description?: string; message?: string; violacoes?: { razao?: string; propriedade?: string }[] };
  const v = j.violacoes?.map((x) => [x.propriedade, x.razao].filter(Boolean).join(": ")).filter(Boolean).join("; ");
  const base = j.detail ?? j.error_description ?? j.title ?? j.message ?? `HTTP ${res.status}`;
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
  const res = await request(cfg, cfg.tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-itau-correlationID": randomUUID(), "x-itau-flowID": randomUUID() }, body });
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
async function api(cfg: ItauPixConfig, method: string, path: string, body?: unknown, what = "API Pix do Itaú", opts: { bare?: boolean } = {}): Promise<HttpRes> {
  const call = async (fresh: boolean) => {
    const token = await getToken(cfg, { fresh });
    return request(cfg, `${cfg.apiUrl.replace(/\/+$/, "")}${path}`, {
      method,
      headers: opts.bare
        ? { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }
        : { authorization: `Bearer ${token}`, "x-itau-apikey": cfg.clientId, "x-itau-correlationID": randomUUID(), ...(body !== undefined ? { "content-type": "application/json; charset=utf-8" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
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
