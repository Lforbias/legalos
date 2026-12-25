import { headers } from "next/headers";
import { primariosAccess, primariosRewrite } from "@/lib/primarios/gate";
import { getTenant } from "@/server/session";

/**
 * Porta do Primários no servidor. O app Primários não é exposto: só responde a esta rota, com o segredo interno.
 * Só entra quem está logado no escritório configurado (PRIMARIOS_ORG_ID) e administra esse escritório.
 */
export const dynamic = "force-dynamic";

async function pass(req: Request, { params }: { params: Promise<{ caminho?: string[] }> }) {
  const access = primariosAccess(await getTenant());
  if (!access) return new Response("Não encontrado", { status: 404 });
  const url = new URL(req.url);
  if (req.method === "POST" && req.headers.get("origin") !== new URL(process.env.APP_URL ?? url.origin).origin) return new Response("Origem não permitida", { status: 403 });
  const path = ((await params).caminho ?? []).map(encodeURIComponent).join("/");
  const upstream = await fetch(`${access.url}/${path}${url.search}`, {
    method: req.method,
    headers: { "x-primarios-segredo": access.secret, ...(req.method === "POST" ? { "content-type": req.headers.get("content-type") ?? "" } : {}) },
    body: req.method === "POST" ? await req.arrayBuffer() : undefined,
    redirect: "manual",
    cache: "no-store",
  }).catch(() => null);
  if (!upstream) return new Response("O Primários não está ligado no servidor.", { status: 502 });
  const type = upstream.headers.get("content-type") ?? "application/octet-stream";
  const out = { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (!type.startsWith("text/html")) return new Response(upstream.body, { status: upstream.status, headers: out });
  return new Response(primariosRewrite(await upstream.text(), (await headers()).get("x-nonce") ?? ""), { status: upstream.status, headers: out });
}

export { pass as GET, pass as POST };
