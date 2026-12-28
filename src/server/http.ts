import { NextResponse } from "next/server";
import { logger } from "@/lib/logging/logger";
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "@/lib/permissions/check";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * Erro de arquivo: quem abriu o link no navegador (Accept: text/html) recebe uma página simples com a saída;
 * os demais continuam recebendo JSON. `links` são endereços internos.
 */
export function fileError(req: Request, status: number, message: string, links: { href: string; label: string }[] = []): NextResponse {
  if (!req.headers.get("accept")?.includes("text/html")) return NextResponse.json({ error: message }, { status });
  const exits = status === 401 ? [{ href: "/login?motivo=sessao", label: "Entrar de novo" }] : links.length ? links : [{ href: "/documentos", label: "Voltar aos documentos" }];
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Arquivo · LegalOS</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F5F7FA;color:#151821;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px;text-align:center}main{max-width:420px}a{display:inline-block;margin:6px;border:1px solid #c8cfd8;border-radius:8px;padding:8px 16px;color:#151821;background:#fff;font-weight:600;text-decoration:none}</style></head><body><main><p>${esc(message)}</p>${exits.map((l) => `<a href="${esc(l.href)}" target="_top">${esc(l.label)}</a>`).join("")}</main></body></html>`;
  return new NextResponse(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'" } });
}

/** Converte erros de domínio em respostas HTTP JSON (para route handlers). Erros inesperados são logados e mascarados. */
export function errorResponse(err: unknown): NextResponse {
  if (err instanceof UnauthorizedError) return NextResponse.json({ error: err.message }, { status: 401 });
  if (err instanceof ForbiddenError) return NextResponse.json({ error: err.message }, { status: 403 });
  if (err instanceof NotFoundError) return NextResponse.json({ error: err.message }, { status: 404 });
  if (err instanceof ConflictError) return NextResponse.json({ error: err.message }, { status: 409 });
  if (err instanceof ValidationError) return NextResponse.json({ error: err.message, fieldErrors: err.fieldErrors }, { status: 422 });
  logger.error("route.unexpected_error", { error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
  return NextResponse.json({ error: "Não foi possível concluir a operação." }, { status: 500 });
}

/** Defesa adicional contra CSRF em POST: o cabeçalho Origin, quando presente, deve ser o mesmo host da requisição. */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // navegadores sempre enviam Origin em POST cross-site; ausência = cliente não-navegador
  try {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
