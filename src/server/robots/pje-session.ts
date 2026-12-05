import { request as playwrightRequest, type APIRequestContext, type BrowserContext } from "playwright-core";
import { db } from "@/lib/db/client";
import { parseProxyUrl } from "@/lib/robots/proxy";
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
export async function savePjeSession(args: { accessId: string; organizationId: string; context: BrowserContext | APIRequestContext; target: PjeTarget; painelUserId?: number | null; loggedIn?: boolean; now?: Date }) {
  const now = args.now ?? new Date();
  const state = await args.context.storageState();
  const cookies = pjeSessionCookies(state.cookies as StoredCookie[], args.target);
  if (!cookies.length) return;
  const cookiesEnc = sealBytes(Buffer.from(JSON.stringify(cookies), "utf8"), requireKey());
  const expiresAt = pjeSessionExpiry(cookies, args.target, now);
  const painel = args.painelUserId ?? undefined;
  await db.portalSession.upsert({
    where: { accessId: args.accessId },
    create: { accessId: args.accessId, organizationId: args.organizationId, cookiesEnc, painelUserId: painel ?? null, loggedInAt: now, expiresAt, lastOkAt: now },
    update: { cookiesEnc, expiresAt, lastOkAt: now, ...(painel !== undefined ? { painelUserId: painel } : {}), ...(args.loggedIn ? { loggedInAt: now } : {}) },
  });
}

export type LivePjeSession = { cookies: StoredCookie[]; painelUserId: number; expiresAt: Date; loggedInAt: Date };

/** Sessão utilizável (não expirada e com o id do painel); senão `null` (precisa de login com navegador). */
export async function loadPjeSession(accessId: string, now: Date = new Date()): Promise<LivePjeSession | null> {
  const row = await db.portalSession.findUnique({ where: { accessId } });
  if (!row || !row.painelUserId || row.expiresAt.getTime() - EXPIRY_MARGIN_MS <= now.getTime()) return null;
  try {
    const cookies = JSON.parse(openBytes(row.cookiesEnc, requireKey()).toString("utf8")) as StoredCookie[];
    return { cookies, painelUserId: row.painelUserId, expiresAt: row.expiresAt, loggedInAt: row.loggedInAt };
  } catch {
    return null;
  }
}

export async function dropPjeSession(accessId: string) {
  await db.portalSession.deleteMany({ where: { accessId } });
}

/** Contexto só de rede (sem Chromium) com a sessão guardada; sai pelo mesmo proxy do login, quando houver. */
export async function openPjeHttpSession(session: LivePjeSession): Promise<{ request: APIRequestContext; close: () => Promise<void> }> {
  const proxy = parseProxyUrl(process.env.ROBOT_PJE_PROXY);
  const request = await playwrightRequest.newContext({
    storageState: { cookies: session.cookies, origins: [] },
    userAgent: browserUserAgent("140.0.0.0"),
    extraHTTPHeaders: { "Accept-Language": "pt-BR,pt;q=0.9" },
    ...(proxy ? { proxy: { server: proxy.server, ...(proxy.username ? { username: proxy.username } : {}), ...(proxy.password ? { password: proxy.password } : {}) } } : {}),
  });
  return { request, close: () => request.dispose() };
}
