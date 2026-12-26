import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db/client";
import { RateLimiter } from "@/lib/security/rate-limit";
import { liveSessions } from "@/lib/whatsapp/qr/live";
import type { CallHandle } from "@/lib/whatsapp/qr/types";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { conversationVisibility } from "./chat-visibility";
import { assertChatContactAllowed } from "./chat-contact-control.service";

/** Ligação é cara em atenção e arriscada para o número: teto baixo por escritório. */
const limit = new RateLimiter(8, 3600_000);
const MAX_PCM = 16_000 * 2 * 40; // 40 segundos

const IDLE_MS = 90_000, MAX_CALL_MS = 8 * 60_000;
type Open = { handle: CallHandle; organizationId: string; userId: string; conversationId: string; startedAt: number; busy: boolean; timer?: NodeJS.Timeout };
const g = globalThis as unknown as { __waCalls?: Map<string, Open>; __waRinging?: Set<string> };
/** Ligações atendidas, esperando a próxima fala. */
const open = (g.__waCalls ??= new Map<string, Open>());
/** Escritórios com uma ligação chamando: a vaga é deles antes de alguém atender. */
const ringing = (g.__waRinging ??= new Set<string>());

function decode(audioBase64: string) {
  const pcm = Buffer.from(audioBase64, "base64");
  if (pcm.length < 3200 || pcm.length > MAX_PCM || pcm.length % 2) throw new ValidationError("Áudio inválido: envie PCM 16 bits, mono, 16 kHz, de até 40 segundos.");
  return pcm;
}

async function close(id: string) {
  const c = open.get(id);
  if (!c) return;
  open.delete(id);
  clearTimeout(c.timer);
  await c.handle.hangup().catch(() => undefined);
}

/** Fala e, se a conversa continua, ouve a resposta. */
async function turn(id: string, pcm: Buffer, keep: boolean) {
  const c = open.get(id)!;
  c.busy = true;
  clearTimeout(c.timer);
  let heard: Buffer = Buffer.alloc(0);
  try {
    await c.handle.say(pcm);
    if (keep && Date.now() - c.startedAt < MAX_CALL_MS) heard = await c.handle.listen();
    else await new Promise((r) => setTimeout(r, 1500));
  } catch (e) {
    await close(id);
    throw e;
  }
  const over = !keep || c.handle.ended() || Date.now() - c.startedAt >= MAX_CALL_MS;
  if (over) await close(id);
  else {
    c.busy = false;
    c.timer = setTimeout(() => void close(id), IDLE_MS);
  }
  return { encerrada: over, ...(heard.length ? { audio: heard.toString("base64") } : {}) };
}

export async function callConversation(ctx: TenantContext, conversationId: string, audioBase64: string, converse = false) {
  assertCan(ctx, "whatsapp:write");
  const pcm = decode(audioBase64);
  const c = await db.whatsappConversation.findFirst({ where: { AND: [{ id: conversationId, organizationId: ctx.organizationId }, conversationVisibility(ctx)] }, select: { accountId: true, waId: true } });
  if (!c) throw new NotFoundError("Conversa não encontrada.");
  if (c.waId.includes("-") || c.waId.includes("@g.us")) throw new ValidationError("Ligação para grupo não é permitida.");
  await assertChatContactAllowed(ctx.organizationId, c.accountId, c.waId);
  const session = liveSessions.get(c.accountId)?.session;
  if (!session) throw new ConflictError("Ligação só funciona no número conectado por QR-Code, e ele precisa estar conectado.");
  if (!session.call) throw new ConflictError("Ligações estão desligadas neste servidor (LEGALOS_WHATSAPP_CALLS).");
  if (ringing.has(ctx.organizationId) || [...open.values()].some((o) => o.organizationId === ctx.organizationId)) throw new ConflictError("Já há uma ligação em andamento.");
  if (!limit.check(`call:${ctx.organizationId}`)) throw new ConflictError("Limite de 8 ligações por hora atingido.");
  const id = randomUUID();
  ringing.add(ctx.organizationId);
  try {
    const handle = await session.call(c.waId);
    await audit({ action: "whatsapp.call_placed", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "whatsapp_conversation", resourceId: conversationId, metadata: { answered: Boolean(handle), conversation: converse }, meta: ctx.meta });
    if (!handle) return { atendida: false, encerrada: true };
    open.set(id, { handle, organizationId: ctx.organizationId, userId: ctx.userId, conversationId, startedAt: Date.now(), busy: true });
  } finally {
    ringing.delete(ctx.organizationId);
  }
  return { atendida: true, ligacaoId: id, ...(await turn(id, pcm, converse)) };
}

export async function continueCall(ctx: TenantContext, callId: string, audioBase64: string, end: boolean) {
  assertCan(ctx, "whatsapp:write");
  const pcm = decode(audioBase64);
  const c = open.get(callId);
  if (!c || c.organizationId !== ctx.organizationId || c.userId !== ctx.userId) throw new NotFoundError("Essa ligação já terminou.");
  if (c.busy) throw new ConflictError("A fala anterior ainda está tocando.");
  return turn(callId, pcm, !end);
}
