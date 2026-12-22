import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { logger } from "@/lib/logging/logger";
import { recordAppError } from "@/server/job-runs";
import { handleItauPixWebhook, PixWebhookAuthError } from "@/server/services/fee-pix-itau.service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Webhook Pix do Itaú (padrão Bacen: o Itaú chama `{webhookUrl}/pix`). Três camadas:
 * 1. segredo por escritório no caminho (comparação em tempo constante);
 * 2. opcional: mTLS validado no proxy (Caddy) — o proxy injeta `x-legalos-pix-mtls` = PIX_WEBHOOK_MTLS_SECRET e este código exige o cabeçalho;
 * 3. sempre: cada Pix é confirmado na API do Itaú (GET /pix/{e2eid}) antes da baixa.
 * 5xx faz o Itaú reenviar.
 */
function mtlsOk(req: Request): boolean {
  const secret = process.env.PIX_WEBHOOK_MTLS_SECRET?.trim();
  if (!secret) return true;
  const a = Buffer.from(req.headers.get("x-legalos-pix-mtls") ?? "");
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request, { params }: { params: Promise<{ orgId: string; token: string; rest?: string[] }> }) {
  const { orgId, token, rest } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(orgId) || !/^[0-9a-f]{48}$/.test(token) || (rest && (rest.length > 1 || (rest[0] && rest[0] !== "pix")))) return NextResponse.json({ error: "Não encontrado." }, { status: 404 });
  if (!mtlsOk(req)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  const raw = await req.text();
  if (raw.length > 256 * 1024) return NextResponse.json({ error: "Corpo grande demais." }, { status: 413 });
  let body: unknown;
  try { body = raw ? JSON.parse(raw) : {}; } catch { return NextResponse.json({ error: "JSON inválido." }, { status: 400 }); }
  try {
    const r = await handleItauPixWebhook(orgId, token, body);
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    if (e instanceof PixWebhookAuthError) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
    await recordAppError("baixa:pix-itau", e);
    logger.error("pix_itau.webhook_failed", { error: e instanceof Error ? e.message : String(e) });
    return NextResponse.json({ error: "Falha ao processar." }, { status: 500 });
  }
}
