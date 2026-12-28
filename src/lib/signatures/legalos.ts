import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** Assinatura eletrônica própria do LegalOS: regras puras (token, código, evidências), sem banco nem rede. */
export const LEGALOS_PROVIDER = "LEGALOS";
export const TOKEN_TTL_DAYS_DEFAULT = 15;
export const CODE_TTL_MS = 10 * 60_000;
export const CODE_MAX_ATTEMPTS = 5;
export const CODE_MAX_SENDS = 5;
export const CODE_MIN_GAP_MS = 60_000;
export const MAX_SIGNERS = 10;
export const MAX_PDF_BYTES = 8 * 1024 * 1024;
export const MAX_PDF_PAGES = 300;

export const sha256Hex = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

/** Token do link: 32 bytes aleatórios (256 bits) em base64url. Só o hash vai para o banco. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export function hashToken(token: string): string {
  return sha256Hex(`legalos-sign-token:${token}`);
}

/** Código de 6 dígitos, uniforme (sem viés de módulo). */
export function newCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}
export function hashCode(code: string, salt: string): string {
  return sha256Hex(`legalos-sign-code:${salt}:${code}`);
}
export function newSalt(): string {
  return randomBytes(16).toString("hex");
}
/** Comparação em tempo constante (os dois lados têm o mesmo tamanho: SHA-256 em hex). */
export function codeMatches(input: string, salt: string, expectedHash: string): boolean {
  if (!/^\d{6}$/.test(input)) return false;
  const a = Buffer.from(hashCode(input, salt), "hex");
  const b = Buffer.from(expectedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Texto de ciência exibido e aceito no momento da assinatura; o hash dele fica nas evidências. */
export const CONSENT_TEXT_VERSION = "v1";
export const CONSENT_TEXT =
  "Li o documento e concordo com o seu conteúdo. Reconheço que esta assinatura eletrônica, feita com o link pessoal e o código de verificação enviados ao meu e-mail ou WhatsApp, é válida entre as partes como manifestação da minha vontade (MP 2.200-2/2001, art. 10, § 2º, e Lei 14.063/2020), e aceito o seu uso em lugar da assinatura de próprio punho.";
export const consentTextHash = (): string => sha256Hex(`${CONSENT_TEXT_VERSION}:${CONSENT_TEXT}`);

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
/** O nome digitado precisa conferir com o cadastrado (sem diferenciar caixa/acentos) — ao menos primeiro e último nome. */
export function typedNameMatches(typed: string, registered: string): boolean {
  const a = fold(typed);
  const b = fold(registered);
  if (a.length < 3 || !b) return false;
  if (a === b) return true;
  const ta = a.split(" ");
  const tb = b.split(" ");
  return ta.length >= 2 && ta[0] === tb[0] && ta[ta.length - 1] === tb[tb.length - 1];
}

export function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const [u = "", d = ""] = email.split("@");
  return `${u.slice(0, 1)}${"*".repeat(Math.max(2, Math.min(6, u.length - 1)))}@${d}`;
}
export function maskPhone(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 8) return null;
  return `(**) *****-${digits.slice(-4)}`;
}
export function maskCpf(cpf: string | null | undefined): string | null {
  const d = (cpf ?? "").replace(/\D/g, "");
  return d.length === 11 ? `***.${d.slice(3, 6)}.***-**` : null;
}
export function normalizeCpf(raw: string | null | undefined): string | null {
  const d = (raw ?? "").replace(/\D/g, "");
  return d ? d : null;
}
/** Dígitos verificadores do CPF. */
export function isValidCpf(raw: string): boolean {
  const d = raw.replace(/\D/g, "");
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const dv = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
}

export const EVENT_TYPES = ["CREATED", "SENT", "OPENED", "CODE_SENT", "CODE_VERIFIED", "CODE_FAILED", "SIGNED", "REFUSED", "CANCELED", "EXPIRED", "LINK_REISSUED", "COMPLETED", "SEALED", "COPY_SENT", "IDENTITY_SUBMITTED", "IDENTITY_APPROVED", "IDENTITY_REJECTED", "IDENTITY_PURGED"] as const;
export type SignatureEventType = (typeof EVENT_TYPES)[number];
export const EVENT_LABEL: Record<SignatureEventType, string> = {
  CREATED: "Pedido criado", SENT: "Link enviado", OPENED: "Link aberto", CODE_SENT: "Código enviado", CODE_VERIFIED: "Código verificado", CODE_FAILED: "Código incorreto",
  SIGNED: "Assinou", REFUSED: "Recusou", CANCELED: "Pedido cancelado", EXPIRED: "Pedido expirou", LINK_REISSUED: "Link reenviado (o anterior deixou de valer)", COMPLETED: "Todos assinaram", SEALED: "PDF selado e guardado", COPY_SENT: "Envio da cópia assinada",
  IDENTITY_SUBMITTED: "Documento e selfie enviados", IDENTITY_APPROVED: "Identidade aprovada pelo escritório", IDENTITY_REJECTED: "Identidade reprovada pelo escritório", IDENTITY_PURGED: "Imagens da identidade apagadas",
};

/** Hash encadeado do evento: qualquer alteração ou remoção no meio da trilha quebra a cadeia. */
export function eventHash(prevHash: string | null, e: { requestId: string; signerId: string | null; type: string; at: Date; ip: string | null; data: unknown }): string {
  return sha256Hex(JSON.stringify([prevHash ?? "", e.requestId, e.signerId ?? "", e.type, e.at.toISOString(), e.ip ?? "", canonicalJson(e.data ?? null)]));
}
function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}
/** Confere a cadeia de eventos (ordem cronológica). */
export function verifyChain(events: { requestId: string; signerId: string | null; type: string; at: Date; ip: string | null; data: unknown; prevHash: string | null; hash: string }[]): boolean {
  let prev: string | null = null;
  for (const e of events) {
    if ((e.prevHash ?? null) !== prev || eventHash(prev, e) !== e.hash) return false;
    prev = e.hash;
  }
  return true;
}

export { SIGNER_STATUS_LABEL } from "./legalos-labels";
