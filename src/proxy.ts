import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth/cookie";
import { BOX_AVAILABLE, BOX_UNAVAILABLE_MESSAGE, isBoxPath } from "@/lib/box-retirement";
import { legalMailArchivePreviewEnabled } from "@/lib/legalmail-archive-preview";

// /api/cron e /api/v1 não usam cookie de sessão: autenticam por conta própria (segredo do agendador / chave de API).
const PUBLIC_PREFIXES = ["/blog", "/ferramentas", "/comunidade", "/acesso", "/minha-conta", "/transparencia", "/sair-das-novidades", "/api/audience", "/sitemap.xml", "/robots.txt", "/brand", "/produto", "/login", "/register", "/forgot-password", "/reset-password", "/accept-invite", "/verify-email", "/api/health", "/api/ready", "/api/cron", "/api/v1", "/api/court-sync", "/api/box-lab", "/api/mcp", "/api/oauth", "/.well-known", "/api/billing/asaas/webhook", "/api/webhooks/fees", "/api/whatsapp/webhook"];

/**
 * Proxy (middleware do Next 16): correlation id + redirecionamento rápido de visitantes sem cookie.
 * ATENÇÃO: a presença do cookie NÃO autentica ninguém. A validação real da sessão acontece no servidor
 * (getSession/requireTenant) em cada página e Server Action.
 */
const isProd = process.env.NODE_ENV === "production";

/** CSP com nonce por requisição (o Next aplica o nonce aos próprios scripts). Sem scripts de terceiros. */
function buildCsp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isProd ? "" : " 'unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://tile.openstreetmap.org",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isProd ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();
  const nonce = btoa(crypto.randomUUID());
  const preview = /^\/api\/documents\/[0-9a-f-]{36}$/i.test(request.nextUrl.pathname) && request.nextUrl.searchParams.get("inline") === "1";
  const csp = preview ? "default-src 'none'; frame-ancestors 'self'" : buildCsp(nonce);
  const headers = new Headers(request.headers);
  headers.set("x-request-id", requestId);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);

  const { pathname, search } = request.nextUrl;
  const isLegalMailPreviewPath = ["/caixa-de-entrada/arquivo", "/caixa-de-entrada/entrada"].includes(pathname)
    || /^\/caixa-de-entrada\/entrada\/[0-9a-f-]{36}$/i.test(pathname);
  const isLegalMailPreview = isLegalMailPreviewPath && legalMailArchivePreviewEnabled();
  // The first Box product pilot is a separate, tenant-authenticated job API. Keep the retired
  // Box surfaces blocked globally; only these two job routes bypass the blanket retirement gate.
  const isBoxPilotJobApi = pathname === "/api/box/jobs" || /^\/api\/box\/jobs\/[0-9a-f-]{36}$/i.test(pathname);
  if (!BOX_AVAILABLE && isBoxPath(pathname) && !isLegalMailPreview && !isBoxPilotJobApi) {
    const res = pathname.startsWith("/api/")
      ? NextResponse.json({ error: { code: "box_removed", message: BOX_UNAVAILABLE_MESSAGE } }, { status: 410 })
      : new NextResponse(BOX_UNAVAILABLE_MESSAGE, { status: 404 });
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Content-Security-Policy", csp);
    return res;
  }
  // A página antiga do escritório foi removida; conserve apenas o endereço como atalho para a vitrine do produto.
  if (pathname === "/inicio") {
    const url = request.nextUrl.clone();
    url.pathname = "/produto";
    const res = NextResponse.redirect(url, 308);
    res.headers.set("x-request-id", requestId);
    res.headers.set("content-security-policy", csp);
    return res;
  }
  // A raiz apresenta o produto para visitantes e usuários autenticados.
  if (pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/produto";
    const res = NextResponse.rewrite(url, { request: { headers } });
    res.headers.set("x-request-id", requestId);
    res.headers.set("content-security-policy", csp);
    return res;
  }
  const isLocalInboxPreview = process.env.NODE_ENV === "development" && pathname === "/preview/caixa-entrada";
  const isPublic = isLocalInboxPreview || pathname === "/api/webhooks/legalmail" || PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (!isPublic && !preview && !request.cookies.has(SESSION_COOKIE)) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
    const res = NextResponse.redirect(url);
    res.headers.set("x-request-id", requestId);
    res.headers.set("content-security-policy", csp);
    return res;
  }

  const res = NextResponse.next({ request: { headers } });
  if (!isPublic && !pathname.startsWith("/api/") && request.cookies.has(SESSION_COOKIE)) res.headers.set("permissions-policy", "camera=(), microphone=(self), geolocation=()");
  res.headers.set("x-request-id", requestId);
  res.headers.set("content-security-policy", csp);
  return res;
}

export const config = {
  matcher: ["/((?!api/importacoes/astrea$|_next/static|_next/image|favicon.ico|icon.svg|manifest.webmanifest|sw.js|offline.html|pwa/).*)"],
};
