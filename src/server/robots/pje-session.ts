import { request as playwrightRequest, type APIRequestContext, type BrowserContext } from "playwright-core";
import { db } from "@/lib/db/client";
import { parseProxyUrl, proxyAppliesTo } from "@/lib/robots/proxy";
import { browserUserAgent } from "@/lib/robots/user-agent";
import { PJE_SSO_ORIGIN, type PjeTarget } from "@/lib/robots/pje/targets";
import { certKey, openBytes, sealBytes } from "@/lib/security/pfx";

/**
 * Sessão do PJe guardada para a checagem leve (sem navegador).
 *
 * Medido no TRT15/TRT2 em 05/12/2026: o login gera um token de acesso de 1 h (`access_token`), renovável pela própria API
 * (`/pje-seguranca/api/token/refresh`) com o `refresh_token` de ~12 h; o login nacional (SSO) também dura ~12 h. Depois de
 * um login com navegador, os cookies do tribunal e do SSO são cifrados e guardados; a checagem monta um contexto só de rede
 * (`request.newContext`, sem Chromium) com eles. Quando o PJe recusa mesmo depois de renovar, a sessão é descartada e o
 * robô volta a logar com navegador.
 */

export type StoredCookie = { name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: "Strict" | "Lax" | "None" };

/** Margem para não começar uma checagem com a sessão no último minuto. */
const EXPIRY_MARGIN_MS = 5 * 60_000;
/** Teto quando o tribunal não informa validade: um pouco abaixo das ~12 h medidas. */
const FALLBACK_TTL_MS = 11 * 3_600_000;

const hostOf = (origin: string) => new URL(origin).hostname;
const matches = (cookieDomain: string, host: string) => {
  const d = cookieDomain.replace(/^\./, "");
  return host === d || host.endsWith(`.${d}`);
};

/** Só os cookies do tribunal e do SSO nacional (nada de outros sites que o navegador tenha tocado). */
export function pjeSessionCookies(all: StoredCookie[], target: Pick<PjeTarget, "origin">): StoredCookie[] {
  const hosts = [hostOf(target.origin), hostOf(PJE_SSO_ORIGIN)];
  return all.filter((c) => hosts.some((h) => matches(c.domain, h)));
}

/** Validade da sessão: a do `refresh_token` do tribunal; senão a da sessão do SSO; senão ~11 h a partir de agora. */
export function pjeSessionExpiry(cookies: StoredCookie[], target: Pick<PjeTarget, "origin">, now: Date = new Date()): Date {
  const tribunal = hostOf(target.origin);
  const at = (name: string, host: string) => cookies.find((c) => c.name === name && matches(c.domain, host) && c.expires > 0)?.expires;
  const seconds = at("refresh_token", tribunal) ?? at("KEYCLOAK_SESSION", hostOf(PJE_SSO_ORIGIN));
  const fallback = now.getTime() + FALLBACK_TTL_MS;
  return new Date(seconds ? Math.min(seconds * 1000, now.getTime() + 13 * 3_600_000) : fallback);
}

function requireKey(): Buffer {
  const k = certKey();
  if (!k) throw new Error("O cofre não está configurado neste sistema.");
  return k;
}

/** Guarda (cifrada) a sessão do contexto logado: navegador depois do login, ou o contexto HTTP depois de uma checagem. */
export async function savePjeSession(args: { accessId: string; organizationId: string; context: BrowserContext | APIRequestContext; target: PjeTarget; painelUserId?: number | null; loggedIn?: boolean; now?: Date; /** O login só funcionou saindo direto pelo servidor: a checagem usa a mesma rota. */ direct?: boolean }) {
  const now = args.now ?? new Date();
  const state = await args.context.storageState();
  const cookies = pjeSessionCookies(state.cookies as StoredCookie[], args.target);
  if (!cookies.length) return;
  const cookiesEnc = sealBytes(Buffer.from(JSON.stringify(args.direct ? { direct: true, cookies } : cookies), "utf8"), requireKey());
  const expiresAt = pjeSessionExpiry(cookies, args.target, now);
  const painel = args.painelUserId ?? undefined;
  await db.portalSession.upsert({
    where: { accessId: args.accessId },
    create: { accessId: args.accessId, organizationId: args.organizationId, cookiesEnc, painelUserId: painel ?? null, loggedInAt: now, expiresAt, lastOkAt: now },
    update: { cookiesEnc, expiresAt, lastOkAt: now, ...(painel !== undefined ? { painelUserId: painel } : {}), ...(args.loggedIn ? { loggedInAt: now } : {}) },
  });
}

export type LivePjeSession = { cookies: StoredCookie[]; painelUserId: number; expiresAt: Date; loggedInAt: Date; direct?: boolean };

/** Sessão utilizável (não expirada e com o id do painel); senão `null` (precisa de login com navegador). */
export async function loadPjeSession(accessId: string, now: Date = new Date()): Promise<LivePjeSession | null> {
  const row = await db.portalSession.findUnique({ where: { accessId } });
  if (!row || !row.painelUserId || row.expiresAt.getTime() - EXPIRY_MARGIN_MS <= now.getTime()) return null;
  try {
    const saved = JSON.parse(openBytes(row.cookiesEnc, requireKey()).toString("utf8")) as StoredCookie[] | { direct: boolean; cookies: StoredCookie[] };
    const { cookies, direct } = Array.isArray(saved) ? { cookies: saved, direct: false } : saved;
    return { cookies, painelUserId: row.painelUserId, expiresAt: row.expiresAt, loggedInAt: row.loggedInAt, ...(direct ? { direct: true } : {}) };
  } catch {
    return null;
  }
}

export async function dropPjeSession(accessId: string) {
  await db.portalSession.deleteMany({ where: { accessId } });
}

/**
 * Sessão recusada ou vencida: apaga os cookies e marca como expirada, mas guarda o id do painel, que o próximo login usa
 * se a tela do painel não responder. Troca de credencial continua apagando tudo (`portal-access.service`).
 */
export async function expirePjeSession(accessId: string, now: Date = new Date()) {
  await db.portalSession.updateMany({ where: { accessId }, data: { cookiesEnc: sealBytes(Buffer.from("[]", "utf8"), requireKey()), expiresAt: now } });
}

/** Contexto só de rede (sem Chromium) com a sessão guardada; sai pelo mesmo proxy do login, quando houver. */
export async function openPjeHttpSession(session: LivePjeSession, targetKey?: string): Promise<{ request: APIRequestContext; close: () => Promise<void> }> {
  const proxy = !session.direct && proxyAppliesTo(targetKey) ? parseProxyUrl(process.env.ROBOT_PJE_PROXY) : null;
  const request = await playwrightRequest.newContext({
    storageState: { cookies: session.cookies, origins: [] },
    userAgent: browserUserAgent("140.0.0.0"),
    extraHTTPHeaders: { "Accept-Language": "pt-BR,pt;q=0.9" },
    ...(proxy ? { proxy: { server: proxy.server, ...(proxy.username ? { username: proxy.username } : {}), ...(proxy.password ? { password: proxy.password } : {}) } } : {}),
  });
  return { request, close: () => request.dispose() };
}

/** Só os cookies do login nacional (sso.cloud.pje.jus.br), que valem para todos os tribunais do PJe. */
export function pjeSsoCookies(all: StoredCookie[]): StoredCookie[] {
  const host = hostOf(PJE_SSO_ORIGIN);
  return all.filter((c) => matches(c.domain, host));
}

/** Guarda o login nacional na credencial única (depois de um login com navegador que deu certo). */
export async function savePjeSso(identityId: string, context: BrowserContext | APIRequestContext, now: Date = new Date()) {
  const state = await context.storageState();
  const cookies = pjeSsoCookies(state.cookies as StoredCookie[]);
  if (!cookies.some((c) => c.name.startsWith("KEYCLOAK_"))) return;
  const session = cookies.find((c) => c.name === "KEYCLOAK_SESSION" && c.expires > 0)?.expires;
  const expiresAt = new Date(session ? Math.min(session * 1000, now.getTime() + 13 * 3_600_000) : now.getTime() + FALLBACK_TTL_MS);
  await db.portalIdentity.update({ where: { id: identityId }, data: { ssoCookiesEnc: sealBytes(Buffer.from(JSON.stringify(cookies), "utf8"), requireKey()), ssoExpiresAt: expiresAt } });
}

/** Login nacional ainda válido, para colocar no navegador antes de entrar em outro tribunal; senão `null`. */
export async function loadPjeSso(identityId: string, now: Date = new Date()): Promise<StoredCookie[] | null> {
  const row = await db.portalIdentity.findUnique({ where: { id: identityId }, select: { ssoCookiesEnc: true, ssoExpiresAt: true } });
  if (!row?.ssoCookiesEnc || !row.ssoExpiresAt || row.ssoExpiresAt.getTime() - EXPIRY_MARGIN_MS <= now.getTime()) return null;
  try {
    return JSON.parse(openBytes(row.ssoCookiesEnc, requireKey()).toString("utf8")) as StoredCookie[];
  } catch {
    return null;
  }
}

/** Esquece o login nacional (ex.: o PJe pediu o autenticador de novo mesmo com ele). */
export async function dropPjeSso(identityId: string) {
  await db.portalIdentity.updateMany({ where: { id: identityId }, data: { ssoCookiesEnc: null, ssoExpiresAt: null } });
}
