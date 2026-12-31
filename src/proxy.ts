import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth/cookie";
import { BOX_AVAILABLE, BOX_UNAVAILABLE_MESSAGE, isBoxPath } from "@/lib/box-retirement";
import { legalMailArchivePreviewEnabled } from "@/lib/legalmail-archive-preview";
import { liveKitCspOrigins } from "@/server/cowork/livekit";
import { THEME_SCRIPT_CSP_HASH } from "@/lib/theme-script";

// /api/cron e /api/v1 não usam cookie de sessão: autenticam por conta própria (segredo do agendador / chave de API).
const PUBLIC_PREFIXES = ["/consulta", "/blog", "/ferramentas", "/comunidade", "/acesso", "/minha-conta", "/transparencia", "/sair-das-novidades", "/api/audience", "/sitemap.xml", "/robots.txt", "/brand", "/inicio", "/produto", "/apresentacao", "/pesquisa-de-preco", "/agendar-demonstracao", "/login", "/register", "/forgot-password", "/reset-password", "/accept-invite", "/verify-email", "/api/health", "/api/ready", "/api/cron", "/api/v1", "/api/security/leaked-key", "/api/court-sync", "/api/box-lab", "/api/mcp", "/api/oauth", "/.well-known", "/api/billing/asaas/webhook", "/api/webhooks/fees", "/api/webhooks/pix-itau", "/api/webhooks/assinaai", "/assinar", "/verificar", "/face-models", "/api/whatsapp/webhook", "/api/cowork/livekit/webhook"];

/**
 * Proxy (middleware do Next 16): correlation id + redirecionamento rápido de visitantes sem cookie.
 * ATENÇÃO: a presença do cookie NÃO autentica ninguém. A validação real da sessão acontece no servidor
 * (getSession/requireTenant) em cada página e Server Action.
 */
const isProd = process.env.NODE_ENV === "production";

/** CSP com nonce por requisição (o Next aplica o nonce aos próprios scripts) e o hash do script de tema. Sem scripts de terceiros. */
function buildCsp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' ${THEME_SCRIPT_CSP_HASH} 'strict-dynamic'${isProd ? "" : " 'unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://tile.openstreetmap.org",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    `connect-src 'self'${liveKitCspOrigins().map((o) => ` ${o}`).join("")}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isProd ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

/** Endereço antigo de uma função que saiu: tela clara, com o motivo e a saída. */
function retiredPage(message: string): string {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Função removida · LegalOS</title><style>html,body{height:100%;margin:0}body{display:flex;align-items:center;justify-content:center;background:#F5F7FA;color:#151821;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px;text-align:center}main{max-width:420px}h1{font-size:20px;margin:0 0 8px}p{color:#606777;margin:0 0 20px}a{display:inline-block;background:#E5243B;color:#fff;border-radius:8px;padding:10px 18px;font-weight:600;text-decoration:none}</style></head><body><main><h1>Essa função não existe mais</h1><p>${message}</p><a href="/">Ir para o início</a></main></body></html>`;
}

export function proxy(request: NextRequest) {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();
  const nonce = btoa(crypto.randomUUID());
  const preview = (/^\/api\/documents\/[0-9a-f-]{36}$/i.test(request.nextUrl.pathname) && request.nextUrl.searchParams.get("inline") === "1") || /^\/assinar\/[A-Za-z0-9_-]{43}\/documento$/.test(request.nextUrl.pathname);
  const csp = preview ? "default-src 'none'; frame-ancestors 'self'" : buildCsp(nonce);
  const headers = new Headers(request.headers);
  headers.set("x-request-id", requestId);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);

  const { pathname, search } = request.nextUrl;
  // para o login saber aonde voltar quando a sessão vence (sempre sobrescreve o que veio de fora)
  headers.set("x-pathname", pathname + search);
  const isLegalMailPreviewPath = ["/caixa-de-entrada/arquivo", "/caixa-de-entrada/entrada"].includes(pathname)
    || /^\/caixa-de-entrada\/entrada\/[0-9a-f-]{36}$/i.test(pathname);
  const isLegalMailPreview = isLegalMailPreviewPath && legalMailArchivePreviewEnabled();
  // The first Box product pilot is a separate, tenant-authenticated job API. Keep the retired
  // Box surfaces blocked globally; only these two job routes bypass the blanket retirement gate.
  const isBoxPilotJobApi = pathname === "/api/box/jobs" || /^\/api\/box\/jobs\/[0-9a-f-]{36}$/i.test(pathname);
  if (!BOX_AVAILABLE && isBoxPath(pathname) && !isLegalMailPreview && !isBoxPilotJobApi) {
    const res = pathname.startsWith("/api/")
      ? NextResponse.json({ error: { code: "box_removed", message: BOX_UNAVAILABLE_MESSAGE } }, { status: 410 })
      : new NextResponse(retiredPage(BOX_UNAVAILABLE_MESSAGE), { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } });
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Content-Security-Policy", csp);
    return res;
  }
  // A raiz leva quem tem sessão direto ao Lobby; visitantes veem a apresentação do produto.
  // O cookie só indica sessão: se estiver vencido, o Lobby valida no servidor e manda para o login.
  if (pathname === "/" && request.cookies.has(SESSION_COOKIE)) {
    const url = request.nextUrl.clone();
    url.pathname = "/escritorio";
    url.search = "";
    const res = NextResponse.redirect(url);
    res.headers.set("x-request-id", requestId);
    res.headers.set("content-security-policy", csp);
    return res;
  }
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
  if (!isPublic && !pathname.startsWith("/api/") && request.cookies.has(SESSION_COOKIE)) {
    // Câmera e tela só no Cowork (onde ficam as reuniões), e só quando a videoconferência está habilitada.
    // Vale para o documento inteiro: a navegação interna do Next mantém a política da página em que o documento abriu.
    const video = (pathname === "/cowork" || pathname.startsWith("/cowork/")) && liveKitCspOrigins().length > 0;
    res.headers.set("permissions-policy", video ? "camera=(self), microphone=(self), display-capture=(self), geolocation=()" : "camera=(), microphone=(self), geolocation=()");
  }
  res.headers.set("x-request-id", requestId);
  res.headers.set("content-security-policy", csp);
  return res;
}

export const config = {
  // Fora do matcher: envios que o buffer do proxy (proxyClientMaxBodySize) cortaria. Essas rotas autenticam sozinhas.
  matcher: ["/((?!api/importacoes/astrea$|api/court-sync/[^/]+/documents$|_next/static|_next/image|favicon.ico|icon.svg|manifest.webmanifest|sw.js|offline.html|pwa/).*)"],
};
