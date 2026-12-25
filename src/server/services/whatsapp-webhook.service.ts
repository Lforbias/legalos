import { applyMessageEvent } from "./chat-message-events.service";
import { timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db/client";
import { downloadMedia } from "@/lib/whatsapp/client";
import { parseWebhook, type InboundMessage, type StatusUpdate } from "@/lib/whatsapp/parse";
import { logger } from "@/lib/logging/logger";
import { onlyDigits } from "@/lib/whatsapp/phone";
import { verifySignature } from "@/lib/whatsapp/signature";
import { applyStatusUpdate, ingestMessage, type IngestAccount } from "./whatsapp-ingest.service";
import { loadAuth } from "./whatsapp-auth";

export class WhatsappWebhookAuthError extends Error {}
export class WhatsappWebhookDisabledError extends Error {}

const cfgEnv = () => ({ secret: process.env.WHATSAPP_APP_SECRET?.trim() ?? "", verify: process.env.WHATSAPP_VERIFY_TOKEN?.trim() ?? "" });

/** Verificação inicial do webhook (GET): a Meta envia hub.verify_token e espera receber hub.challenge de volta. */
export function verifyChallenge(mode: string | null, token: string | null, challenge: string | null): string {
  const { verify } = cfgEnv();
  if (verify.length < 16) throw new WhatsappWebhookDisabledError();
  const a = Buffer.from(token ?? "");
  const b = Buffer.from(verify);
  if (mode !== "subscribe" || !challenge || a.length !== b.length || !timingSafeEqual(a, b)) throw new WhatsappWebhookAuthError();
  return challenge;
}

type Account = IngestAccount;

async function processInbound(account: Account, m: InboundMessage): Promise<void> {
  // a Meta já manda com DDI: acrescentar 55 estragaria número estrangeiro. Sem telefone, vem só o identificador do usuário.
  const waId = m.from.startsWith("bsuid:") ? m.from : onlyDigits(m.from);
  if (!waId) return;
  const media = m.media;
  await ingestMessage(account, {
    waMessageId: m.id, waId, contactName: m.contactName, type: m.type, text: m.text, timestamp: m.timestamp, fromMe: false, referral:m.referral, replyTo: m.replyTo ?? null,
    media: media
      ? {
          mime: media.mime, filename: media.filename,
          fetch: async () => {
            const { auth, cfg } = await loadAuth(account.organizationId, account.id);
            return downloadMedia(cfg, auth.token, media.id);
          },
        }
      : null,
  });
}

async function processStatus(account: Account, s: StatusUpdate): Promise<void> {
  await applyStatusUpdate(account.organizationId, s.id, s.status, s.error);
}

/**
 * Recebe o POST da Meta. Autentica pela assinatura HMAC-SHA256 do corpo bruto (WHATSAPP_APP_SECRET).
 * Cada mensagem é gravada uma só vez. Erro inesperado lança (resposta 5xx → a Meta reenvia).
 */
export async function handleWebhook(rawBody: string, signature: string | null): Promise<{ messages: number; statuses: number }> {
  const { secret } = cfgEnv();
  if (!secret) throw new WhatsappWebhookDisabledError();
  if (!verifySignature(rawBody, signature, secret)) throw new WhatsappWebhookAuthError();
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return { messages: 0, statuses: 0 };
  }
  let nm = 0;
  let ns = 0;
  // uma mensagem que falha não segura as demais do lote; o erro sobe no fim para a Meta reenviar
  let failure: unknown = null;
  for (const change of parseWebhook(json)) {
    const account = await db.whatsappAccount.findFirst({ where: { phoneNumberId: change.phoneNumberId, enabled: true, provider: "META" }, select: { id: true, organizationId: true, awayEnabled: true, awayMessage: true, openFrom: true, openUntil: true, openDays: true } });
    if (!account) {
      // número que não é de nenhum escritório (ou desligado)
      logger.warn("whatsapp.webhook_unknown_phone_number_id", { phoneNumberId: change.phoneNumberId.slice(0, 40), messages: change.messages.length, statuses: change.statuses.length });
      continue;
    }
    for (const m of change.messages) {
      try {
        await processInbound(account, m);
        nm++;
      } catch (e) {
        failure ??= e;
      }
    }
    for (const a of change.actions) {
      try {
        const waId = a.from.startsWith("bsuid:") ? a.from : onlyDigits(a.from);
        await applyMessageEvent(account, { kind: a.kind, target: a.target, value: a.value, at: a.timestamp, fromMe: false, waId });
      } catch (e) {
        failure ??= e;
      }
    }
    for (const s of change.statuses) {
      await processStatus(account, s);
      ns++;
    }
  }
  if (failure) throw failure;
  return { messages: nm, statuses: ns };
}
