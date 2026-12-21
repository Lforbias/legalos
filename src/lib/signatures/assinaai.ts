import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Cliente da API pública da Assina AI (https://docs.assinaai.com).
 * Autenticação: `Authorization: Bearer sk_live_...`. Não existe ambiente de testes: toda chave opera em produção.
 */
export const ASSINAAI_PROVIDER = "ASSINA_AI";
const DEFAULT_BASE = "https://api.assinaai.com/api";
const TIMEOUT_MS = 20_000;

export const assinaaiBase = () => (process.env.ASSINAAI_API_URL?.trim() || DEFAULT_BASE).replace(/\/+$/, "");

/** Chaves da Assina AI: `sk_live_` + texto. Nunca é registrada em log. */
export const isAssinaAiKey = (k: string) => /^sk_live_[A-Za-z0-9_-]{8,}$/.test(k);
export const keyHint = (k: string) => `sk_live_…${k.slice(-4)}`;

export class AssinaAiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null) {
    super(message);
    this.name = "AssinaAiError";
  }
  /** Chave recusada ou revogada: a integração precisa ser reconectada. */
  get authFailed() {
    return this.status === 401 || (this.status === 403 && this.code !== "PLAN_UPGRADE_REQUIRED");
  }
}

type Body = Record<string, unknown>;

function friendly(status: number, code: string | null, apiMessage: string | null): string {
  if (status === 401) return "A chave do Assina AI foi recusada ou revogada. Gere outra no painel e reconecte.";
  if (code === "PLAN_UPGRADE_REQUIRED") return "O plano do Assina AI deste escritório não inclui acesso à API. Contrate o recurso no painel do Assina AI.";
  if (status === 403) return "A chave informada não é uma chave de API (sk_live_). Gere uma em Configurações → Integrações → API Keys.";
  if (status === 429) return "O Assina AI limitou as consultas por alguns minutos. Tente de novo em instantes.";
  if (status === 404) return "Não encontrado no Assina AI (o envelope pode ter sido apagado lá).";
  if (status === 413) return "O arquivo é maior do que o Assina AI aceita.";
  if (status === 422 || status === 400) return apiMessage ? `O Assina AI recusou o envio: ${apiMessage}` : "O Assina AI recusou o envio.";
  return "O Assina AI não respondeu como esperado. Tente de novo em instantes.";
}

async function call<T>(apiKey: string, method: string, path: string, opts: { json?: Body; headers?: Record<string, string> } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${assinaaiBase()}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json", ...(opts.json ? { "Content-Type": "application/json" } : {}), ...opts.headers },
      body: opts.json ? JSON.stringify(opts.json) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    throw new AssinaAiError("Não foi possível falar com o Assina AI agora. Tente de novo em instantes.", 0, null);
  }
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const o = (data && typeof data === "object" ? data : {}) as { code?: string; message?: string; errors?: { field?: string; message?: string }[] };
    const detail = o.errors?.length ? o.errors.map((e) => `${e.field ?? ""} ${e.message ?? ""}`.trim()).join("; ") : (o.message ?? null);
    throw new AssinaAiError(friendly(res.status, o.code ?? null, detail), res.status, o.code ?? null);
  }
  return data as T;
}

export type AssinaAiAccount = { planName: string | null; documentsAvailable: number | null };
export async function getAccount(apiKey: string): Promise<AssinaAiAccount> {
  const a = await call<{ planName?: string; documentsAvailable?: number }>(apiKey, "GET", "/v1/account");
  return { planName: a?.planName ?? null, documentsAvailable: typeof a?.documentsAvailable === "number" ? a.documentsAvailable : null };
}

/** Celular só com dígitos, com DDD, sem o 55 do país. */
export function brPhone(raw: string): string {
  let d = raw.replace(/\D/g, "");
  if (d.length > 11 && d.startsWith("55")) d = d.slice(2);
  return d;
}

export type EnvelopeInput = { fileName: string; pdf: Buffer; documentName: string; signerName: string; channel: "EMAIL" | "WHATSAPP"; email?: string | null; phone?: string | null; deadline?: string | null; message?: string | null };

/** Corpo do `POST /v1/envelopes` (PDF em base64). Uma pessoa assina; a posição da assinatura é escolhida por ela no documento. */
export function buildEnvelopeBody(i: EnvelopeInput): Body {
  const recipient: Body = { name: i.signerName, senderType: i.channel, authenticationType: "DEFAULT_SIGN", routingOrder: 1, action: "SIGN" };
  if (i.channel === "EMAIL") recipient.email = i.email;
  else recipient.phone = brPhone(i.phone ?? "");
  const cfg: Body = { documentName: i.documentName };
  if (i.deadline) cfg.signatureDeadline = i.deadline;
  if (i.message) cfg.customEmailMessage = i.message;
  const name = /\.pdf$/i.test(i.fileName) ? i.fileName : `${i.fileName}.pdf`;
  return { fileName: name, fileBase64: i.pdf.toString("base64"), envelope: { documentSendConfig: cfg, signatures: [{ recipient }] } };
}

export type CreatedEnvelope = { id: string; recipientId: string | null; status: string };
export async function createEnvelope(apiKey: string, i: EnvelopeInput, idempotencyKey: string): Promise<CreatedEnvelope> {
  const r = await call<{ id?: string; status?: string; signatures?: { recipient?: { id?: string } }[] }>(apiKey, "POST", "/v1/envelopes", { json: buildEnvelopeBody(i), headers: { "Idempotency-Key": idempotencyKey } });
  if (!r?.id) throw new AssinaAiError("O Assina AI não devolveu o número do envelope.", 502, null);
  return { id: r.id, recipientId: r.signatures?.[0]?.recipient?.id ?? null, status: r.status ?? "SENT_FOR_SIGNATURE" };
}

export type EnvelopeState = { status: string; recipients: { id: string | null; status: string | null }[] };
export async function getEnvelope(apiKey: string, id: string): Promise<EnvelopeState> {
  const r = await call<{ status?: string; signatures?: { recipient?: { id?: string; status?: string } }[] }>(apiKey, "GET", `/v1/envelopes/${encodeURIComponent(id)}`);
  return { status: r?.status ?? "", recipients: (r?.signatures ?? []).map((s) => ({ id: s.recipient?.id ?? null, status: s.recipient?.status ?? null })) };
}

/** Link novo (expira em 90 min) do PDF assinado, ou null se ainda não há. */
export async function getSignedPdfUrl(apiKey: string, id: string): Promise<string | null> {
  const list = await call<{ signed?: boolean; url?: string }[]>(apiKey, "GET", `/v1/envelopes/${encodeURIComponent(id)}/download`);
  const hit = (Array.isArray(list) ? list : []).find((d) => d.signed && d.url);
  return hit?.url ?? null;
}

/**
 * Hosts de onde o PDF assinado pode ser baixado. O link vem da resposta da API (não do usuário), mas mesmo assim só aceitamos
 * https em hosts conhecidos (a própria API, o domínio da Assina AI e armazenamentos públicos de nuvem) para evitar SSRF.
 * `ASSINAAI_DOWNLOAD_HOSTS` (lista separada por vírgula) acrescenta hosts exatos. Em desenvolvimento/testes, se a API estiver
 * em http (ASSINAAI_API_URL), o mesmo host e porta dela também vale.
 */
const CLOUD_STORAGE_SUFFIXES = [".amazonaws.com", ".cloudfront.net", ".storage.googleapis.com", ".r2.cloudflarestorage.com", ".blob.core.windows.net"];
export function isAllowedSignedPdfUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  const api = new URL(assinaaiBase());
  if (u.protocol === "http:") return api.protocol === "http:" && u.host === api.host;
  if (u.protocol !== "https:" || (u.port && u.port !== "443")) return false;
  if (host === api.hostname.toLowerCase() || host === "assinaai.com" || host.endsWith(".assinaai.com")) return true;
  if (CLOUD_STORAGE_SUFFIXES.some((s) => host.endsWith(s) || host === s.slice(1))) return true;
  return (process.env.ASSINAAI_DOWNLOAD_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean).includes(host);
}

export const MAX_SIGNED_PDF_BYTES = 8 * 1024 * 1024;

/** Baixa o PDF assinado: só de hosts permitidos, sem enviar a chave de API, sem seguir redirecionamento para fora da lista, com limite de tamanho. */
export async function downloadSignedPdf(url: string): Promise<Buffer> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    if (!isAllowedSignedPdfUrl(current)) throw new AssinaAiError("O Assina AI indicou um endereço de download não permitido.", 0, "DOWNLOAD_HOST_NOT_ALLOWED");
    let res: Response;
    try {
      res = await fetch(current, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(30_000), cache: "no-store", headers: { Accept: "application/pdf" } });
    } catch {
      throw new AssinaAiError("Não foi possível baixar o PDF assinado agora.", 0, "DOWNLOAD_FAILED");
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new AssinaAiError("Resposta de download inválida.", res.status, "DOWNLOAD_FAILED");
      current = new URL(loc, current).toString();
      continue;
    }
    if (!res.ok) throw new AssinaAiError(`O download do PDF assinado falhou (HTTP ${res.status}).`, res.status, "DOWNLOAD_FAILED");
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > MAX_SIGNED_PDF_BYTES) throw new AssinaAiError("O PDF assinado é maior do que 8 MB.", 413, "DOWNLOAD_TOO_LARGE");
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body?.getReader();
    if (!reader) throw new AssinaAiError("Resposta de download vazia.", 502, "DOWNLOAD_FAILED");
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > MAX_SIGNED_PDF_BYTES) { await reader.cancel().catch(() => undefined); throw new AssinaAiError("O PDF assinado é maior do que 8 MB.", 413, "DOWNLOAD_TOO_LARGE"); }
        chunks.push(value);
      }
    } catch (e) {
      if (e instanceof AssinaAiError) throw e;
      throw new AssinaAiError("O download do PDF assinado foi interrompido.", 0, "DOWNLOAD_FAILED");
    }
    const buf = Buffer.concat(chunks);
    if (buf.length === 0 || buf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new AssinaAiError("O arquivo baixado não é um PDF.", 502, "DOWNLOAD_NOT_PDF");
    return buf;
  }
  throw new AssinaAiError("Redirecionamentos demais ao baixar o PDF assinado.", 502, "DOWNLOAD_FAILED");
}

export async function resendLink(apiKey: string, envelopeId: string, recipientId: string, c: { channel: "EMAIL" | "WHATSAPP"; email?: string | null; phone?: string | null }) {
  const json: Body = { senderType: c.channel, ...(c.channel === "EMAIL" ? { email: c.email } : { phone: brPhone(c.phone ?? "") }) };
  await call<unknown>(apiKey, "POST", `/v1/envelopes/resend-signer-link/${encodeURIComponent(envelopeId)}/${encodeURIComponent(recipientId)}`, { json });
}

export async function cancelEnvelope(apiKey: string, envelopeId: string) {
  await call<unknown>(apiKey, "DELETE", `/v1/envelopes/soft-delete/${encodeURIComponent(envelopeId)}`);
}

export async function registerWebhook(apiKey: string, url: string): Promise<{ id: string; secret: string }> {
  const r = await call<{ id?: string; secret?: string }>(apiKey, "POST", "/v1/webhooks", { json: { url, eventType: "ALL_EVENTS" } });
  if (!r?.id || !r?.secret) throw new AssinaAiError("O Assina AI não devolveu o segredo do webhook.", 502, null);
  return { id: r.id, secret: r.secret };
}

export async function deleteWebhook(apiKey: string, id: string) {
  await call<unknown>(apiKey, "DELETE", `/v1/webhooks/${encodeURIComponent(id)}`);
}

/** `X-Webhook-Signature` = Base64(HMAC-SHA256(corpo cru, secret)). Compara em tempo constante. */
export function verifyWebhookSignature(rawBody: Buffer | string, received: string | null | undefined, secret: string): boolean {
  if (!received || !secret) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Traduz o estado do envelope para o resultado do LegalOS; null = ainda aguardando. */
export function outcomeFromEnvelope(status: string | null | undefined, recipientStatuses: (string | null)[] = []): "SIGNED" | "CANCELED" | null {
  if (status === "COMPLETED") return "SIGNED";
  if (status === "DELETED") return "CANCELED";
  if (recipientStatuses.length > 0 && recipientStatuses.every((s) => s === "DELETED")) return "CANCELED";
  return null;
}
