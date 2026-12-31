import { NextResponse, type NextRequest } from "next/server";
import { RateLimiter } from "@/lib/security/rate-limit";
import { errorResponse } from "@/server/http";
import { getRequestMeta } from "@/server/session";
import { reportLeakedToken } from "@/server/services/platform-key-leak.service";

export const dynamic = "force-dynamic";

const limiter = new RateLimiter(10, 60_000);

/** Quem encontrar uma chave exposta manda a própria chave (`{ "token": "lgos_..." }`) e ela é desativada na hora. */
export async function POST(req: NextRequest) {
  try {
    const meta = await getRequestMeta();
    if (!limiter.check(meta.ipAddress ?? "?")) return NextResponse.json({ error: "Muitas tentativas. Aguarde um minuto." }, { status: 429 });
    const body = (await req.json().catch(() => null)) as { token?: unknown } | null;
    const token = typeof body?.token === "string" ? body.token.slice(0, 2000) : "";
    const r = token ? await reportLeakedToken(token, meta) : null;
    // não conta nada sobre o escritório a quem só enviou a chave
    return r ? NextResponse.json({ revoked: true }) : NextResponse.json({ error: "Chave não reconhecida." }, { status: 404 });
  } catch (e) {
    return errorResponse(e);
  }
}
