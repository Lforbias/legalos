/**
 * Chaves e prazos a vencer da PRÓPRIA plataforma. Regra: nunca guardar nem devolver o segredo, só nome e data.
 * O que dá para descobrir sozinho (TLS e domínio do APP_URL, certificado PEM configurado, chaves no formato JWT) é lido na hora.
 */
import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import tls from "node:tls";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { audit } from "./audit.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

export const EXPIRY_KINDS = { TOKEN: "Chave ou token", DOMINIO: "Domínio", CERTIFICADO: "Certificado", OUTRO: "Outro" } as const;
export type ExpiryKind = keyof typeof EXPIRY_KINDS;
export const DEFAULT_WARN_DAYS = 30;

export type ExpiryItem = {
  id: string | null; // null = descoberto sozinho
  name: string;
  kind: ExpiryKind;
  expiresOn: string | null; // AAAA-MM-DD; null = não foi possível descobrir
  warnDays: number;
  daysLeft: number | null;
  state: "vencido" | "perto" | "ok" | "desconhecido";
};

export type ExpiryInput = { name: string; kind: ExpiryKind; expiresOn: string; warnDays: number };
export type Probes = { env?: Record<string, string | undefined>; now?: Date; fetchImpl?: typeof fetch; tlsValidTo?: (host: string) => Promise<Date | null> };

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const todaySaoPaulo = (now: Date) => now.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

function item(base: Pick<ExpiryItem, "id" | "name" | "kind" | "expiresOn" | "warnDays">, now: Date): ExpiryItem {
  if (!base.expiresOn) return { ...base, daysLeft: null, state: "desconhecido" };
  const daysLeft = Math.round((Date.parse(base.expiresOn) - Date.parse(todaySaoPaulo(now))) / DAY);
  return { ...base, daysLeft, state: daysLeft < 0 ? "vencido" : daysLeft <= base.warnDays ? "perto" : "ok" };
}

/** Só a data do campo `exp` de uma chave no formato JWT. O valor nunca sai daqui. */
export function jwtExpiry(value: string): Date | null {
  const parts = value.split(".");
  if (parts.length !== 3 || !parts[0]!.startsWith("eyJ")) return null;
  try {
    const exp = (JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as { exp?: unknown }).exp;
    return typeof exp === "number" && exp > 0 && exp < 1e11 ? new Date(exp * 1000) : null;
  } catch {
    return null;
  }
}

export function publicHost(appUrl: string | undefined): { host: string; domain: string; https: boolean } | null {
  try {
    const u = new URL(appUrl ?? "");
    const host = u.hostname.toLowerCase();
    if (!host.includes(".") || isIP(host) || /\.(localhost|local|test|internal)$/.test(host)) return null;
    const labels = host.split(".");
    const take = host.endsWith(".br") && labels.length >= 3 ? 3 : 2;
    return { host, domain: labels.slice(-take).join("."), https: u.protocol === "https:" };
  } catch {
    return null;
  }
}

/** Lê a validade do certificado sem validar a cadeia: um certificado já vencido também precisa aparecer. Nada é enviado. */
function tlsValidTo(host: string): Promise<Date | null> {
  return new Promise((resolve) => {
    const socket = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false, timeout: 4000 });
    const done = (d: Date | null) => { socket.destroy(); resolve(d); };
    socket.once("secureConnect", () => {
      const d = new Date(socket.getPeerCertificate().valid_to ?? "");
      done(Number.isNaN(d.getTime()) ? null : d);
    });
    socket.once("timeout", () => done(null));
    socket.once("error", () => done(null));
  });
}

async function domainExpiry(domain: string, fetchImpl: typeof fetch): Promise<Date | null> {
  const base = domain.endsWith(".br") ? "https://rdap.registro.br" : "https://rdap.org";
  try {
    const res = await fetchImpl(`${base}/domain/${encodeURIComponent(domain)}`, { signal: AbortSignal.timeout(4000), headers: { accept: "application/rdap+json" } });
    if (!res.ok) return null;
    const body = (await res.json()) as { events?: { eventAction?: string; eventDate?: string }[] };
    const d = new Date(body.events?.find((e) => e.eventAction === "expiration")?.eventDate ?? "");
    return Number.isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

/** Consulta de rede guardada por 6 h (10 min quando falha), para a tela não repetir a cada abertura. */
const cache = new Map<string, { at: number; value: Date | null }>();
async function cached(key: string, load: () => Promise<Date | null>): Promise<Date | null> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (hit.value ? 6 * 3_600_000 : 600_000)) return hit.value;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export async function discoverExpiries(probes: Probes = {}): Promise<ExpiryItem[]> {
  const env = probes.env ?? process.env;
  const now = probes.now ?? new Date();
  const auto = (name: string, kind: ExpiryKind, d: Date | null, warnDays = DEFAULT_WARN_DAYS) => item({ id: null, name, kind, expiresOn: d ? isoDay(d) : null, warnDays }, now);
  const out: ExpiryItem[] = [];
  const site = publicHost(env.APP_URL);
  if (site) {
    const injected = !!(probes.tlsValidTo || probes.fetchImpl);
    const readTls = () => (probes.tlsValidTo ?? tlsValidTo)(site.host);
    const readDomain = () => domainExpiry(site.domain, probes.fetchImpl ?? fetch);
    const [cert, domain] = await Promise.all([
      site.https ? (injected ? readTls() : cached(`tls:${site.host}`, readTls)) : null,
      injected ? readDomain() : cached(`rdap:${site.domain}`, readDomain),
    ]);
    // Certificado automático (Let's Encrypt) renova a ~30 dias do fim: avisar só se passar disso.
    if (site.https) out.push(auto(`Certificado do site (${site.host})`, "CERTIFICADO", cert, 20));
    out.push(auto(`Domínio ${site.domain}`, "DOMINIO", domain));
  }
  if (env.MNI_EXTRA_CA_FILE) {
    let validTo: Date | null = null;
    try {
      validTo = new Date(new X509Certificate(await readFile(env.MNI_EXTRA_CA_FILE)).validTo);
    } catch {
      validTo = null;
    }
    out.push(auto("Certificado extra dos tribunais (MNI_EXTRA_CA_FILE)", "CERTIFICADO", validTo));
  }
  for (const [key, value] of Object.entries(env)) {
    if (!value || !/(_KEY|_TOKEN|_SECRET|_PASS)$/.test(key)) continue;
    const d = jwtExpiry(value);
    if (d) out.push(auto(`Chave ${key}`, "TOKEN", d));
  }
  return out;
}

const ORDER = { vencido: 0, perto: 1, desconhecido: 2, ok: 3 } as const;

export async function listExpiries(pc: PlatformCtx, probes: Probes = {}): Promise<ExpiryItem[]> {
  await assertPlatform(pc);
  const now = probes.now ?? new Date();
  const [saved, found] = await Promise.all([db.platformExpiry.findMany(), discoverExpiries(probes)]);
  const manual = saved.map((s) => item({ id: s.id, name: s.name, kind: s.kind as ExpiryKind, expiresOn: isoDay(s.expiresOn), warnDays: s.warnDays }, now));
  return [...found, ...manual].sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.daysLeft ?? 0) - (b.daysLeft ?? 0));
}

function validate(i: ExpiryInput) {
  const name = i.name.trim();
  if (name.length < 2 || name.length > 80) throw new ValidationError("Dê um nome de 2 a 80 letras.");
  // Sequência longa misturando letras e números tem cara de chave colada no lugar do nome.
  if ((name.match(/[A-Za-z0-9_+/=.-]{24,}/g) ?? []).some((w) => /\d/.test(w) && /[A-Za-z]/.test(w))) throw new ValidationError("Parece que você colou a própria chave. Escreva só um nome (ex.: “Token do WhatsApp”).");
  if (!(i.kind in EXPIRY_KINDS)) throw new ValidationError("Tipo inválido.");
  const date = new Date(`${i.expiresOn}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.expiresOn) || Number.isNaN(date.getTime()) || isoDay(date) !== i.expiresOn) throw new ValidationError("Data de vencimento inválida.");
  if (!Number.isInteger(i.warnDays) || i.warnDays < 1 || i.warnDays > 365) throw new ValidationError("O aviso deve ser de 1 a 365 dias antes.");
  return { name, kind: i.kind, expiresOn: date, warnDays: i.warnDays };
}

export async function createExpiry(pc: PlatformCtx, input: ExpiryInput) {
  await assertPlatform(pc);
  const row = await db.platformExpiry.create({ data: validate(input) });
  await audit({ action: "platform.expiry_create", userId: pc.userId, meta: pc.meta, resourceType: "platform_expiry", resourceId: row.id });
  return row;
}

/** Usado ao renovar: troca só a data. */
export async function renewExpiry(pc: PlatformCtx, id: string, expiresOn: string) {
  await assertPlatform(pc);
  const row = await db.platformExpiry.findUnique({ where: { id } });
  if (!row) throw new NotFoundError("Prazo não encontrado.");
  const data = validate({ name: row.name, kind: row.kind as ExpiryKind, expiresOn, warnDays: row.warnDays });
  await db.platformExpiry.update({ where: { id }, data: { expiresOn: data.expiresOn } });
  await audit({ action: "platform.expiry_update", userId: pc.userId, meta: pc.meta, resourceType: "platform_expiry", resourceId: id });
}

export async function deleteExpiry(pc: PlatformCtx, id: string) {
  await assertPlatform(pc);
  const { count } = await db.platformExpiry.deleteMany({ where: { id } });
  if (!count) throw new NotFoundError("Prazo não encontrado.");
  await audit({ action: "platform.expiry_delete", userId: pc.userId, meta: pc.meta, resourceType: "platform_expiry", resourceId: id });
}
