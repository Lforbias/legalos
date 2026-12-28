import { checkItems, hasUncheckable, itemsToCheck, maskItem, type Official } from "@/lib/antifraud/detect";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { normalizeWaId } from "@/lib/whatsapp/phone";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { isUniqueViolation } from "./db-errors";
import { notify } from "./notification.service";
import { systemSendText } from "./whatsapp.service";

/**
 * Selo contra o golpe do falso advogado. O cliente manda ao número oficial uma chave Pix, um Copia e Cola ou um
 * telefone; o sistema compara com os canais do escritório, avisa a equipe e, se o escritório ligar, responde.
 * Não afirma que é golpe, não usa IA e não usa código que o golpista possa copiar.
 */

export const REPLY_UNKNOWN = "⚠️ Não pague ainda. Não reconhecemos estes dados nos registros do escritório. Nossa equipe foi avisada e vai falar com você por aqui.";
export const replyKnown = (items: string[]) => `Conferimos: ${items.join(", ")} consta nos registros do escritório. Antes de pagar, confira o nome de quem recebe na tela do seu banco. Na dúvida, não pague e fale com a equipe.`;
export const defaultWarning = (checks: boolean) =>
  checks
    ? "Atenção contra golpes: se receber pedido de pagamento em nome do escritório, não pague antes de enviar para este número a chave Pix, o Copia e Cola ou o telefone que recebeu."
    : "Atenção contra golpes: se receber pedido de pagamento em nome do escritório, não pague antes de confirmar com a equipe por este número.";

/** Limite por conversa: protege contra laço de robôs e contra usar a resposta para testar chaves e telefones. */
export const MAX_CHECKS_PER_DAY = 5;

async function officialChannels(organizationId: string, extra: { pixKeys: string[]; phones: string[] }): Promise<Official> {
  const [itau, accounts, pix, asaas] = await Promise.all([
    db.feeItauPixConfig.findUnique({ where: { organizationId }, select: { pixKey: true } }),
    db.whatsappAccount.findMany({ where: { organizationId }, select: { displayPhone: true, qrPhone: true } }),
    db.feePixCharge.findMany({ where: { organizationId, status: "PENDING", pixCopiaECola: { startsWith: "000201" }, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, select: { pixCopiaECola: true }, orderBy: { createdAt: "desc" }, take: 2000 }),
    db.feeCharge.findMany({ where: { organizationId, status: { in: ["PENDING", "OVERDUE"] }, pixPayload: { not: null } }, select: { pixPayload: true }, orderBy: { createdAt: "desc" }, take: 2000 }),
  ]);
  return {
    keys: [...(itau ? [itau.pixKey] : []), ...extra.pixKeys],
    phones: [...accounts.flatMap((a) => [a.displayPhone, a.qrPhone]), ...extra.phones].filter((p): p is string => Boolean(p)),
    openCharges: [...pix.map((c) => c.pixCopiaECola), ...asaas.map((c) => c.pixPayload!)],
  };
}

export async function getAntiFraud(ctx: TenantContext) {
  assertCan(ctx, "whatsapp:manage");
  const [s, checks] = await Promise.all([
    db.antiFraudSettings.findUnique({ where: { organizationId: ctx.organizationId } }),
    db.antiFraudCheck.findMany({ where: { organizationId: ctx.organizationId }, orderBy: { createdAt: "desc" }, take: 15, select: { id: true, known: true, items: true, replied: true, createdAt: true, conversationId: true } }),
  ]);
  const channels = await officialChannels(ctx.organizationId, { pixKeys: [], phones: [] });
  return {
    verifyEnabled: s?.verifyEnabled ?? false,
    autoReply: s?.autoReply ?? false,
    warnOnCharges: s?.warnOnCharges ?? false,
    warningText: s?.warningText ?? "",
    pixKeys: s?.pixKeys ?? [],
    phones: s?.phones ?? [],
    automatic: { pixKeys: channels.keys, phones: channels.phones },
    canEditChannels: can(ctx, "finance:manage"),
    checks,
  };
}

export type AntiFraudInput = { verifyEnabled: boolean; autoReply: boolean; warnOnCharges: boolean; warningText: string; pixKeys: string[]; phones: string[] };

const cleanList = (list: string[]) => [...new Set(list.map((x) => x.trim()).filter(Boolean))];

export async function saveAntiFraud(ctx: TenantContext, input: AntiFraudInput) {
  assertCan(ctx, "whatsapp:manage");
  const pixKeys = cleanList(input.pixKeys);
  const phones = cleanList(input.phones);
  if (pixKeys.length > 20 || pixKeys.some((k) => k.length < 8 || k.length > 100)) throw new ValidationError("Confira as chaves Pix (até 20).", { pixKeys: ["Uma chave por linha, completa."] });
  if (phones.length > 20 || phones.some((p) => !normalizeWaId(p))) throw new ValidationError("Confira os telefones (até 20, com DDD).", { phones: ["Um telefone por linha, com DDD."] });
  const current = await db.antiFraudSettings.findUnique({ where: { organizationId: ctx.organizationId } });
  const changedChannels = JSON.stringify([current?.pixKeys ?? [], current?.phones ?? []]) !== JSON.stringify([pixKeys, phones]);
  // quem declara uma chave "oficial" decide para onde o cliente pode pagar: exige também o financeiro
  if (changedChannels && !can(ctx, "finance:manage")) throw new ForbiddenError("Só quem administra o financeiro pode mudar as chaves e telefones oficiais.");
  const data = { verifyEnabled: input.verifyEnabled, autoReply: input.verifyEnabled && input.autoReply, warnOnCharges: input.warnOnCharges, warningText: input.warningText.trim().slice(0, 500) || null, pixKeys, phones, updatedById: ctx.userId };
  await db.antiFraudSettings.upsert({ where: { organizationId: ctx.organizationId }, create: { organizationId: ctx.organizationId, ...data }, update: data });
  await audit({ action: "whatsapp.antifraud_settings", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "anti_fraud", resourceId: ctx.organizationId, metadata: { verify: data.verifyEnabled, reply: data.autoReply, warn: data.warnOnCharges, keys: pixKeys.length, phones: phones.length, changedChannels }, meta: ctx.meta });
}

/** Aviso fixo para acrescentar às cobranças pelo WhatsApp; null quando o escritório não ligou. */
export async function chargeWarning(organizationId: string): Promise<string | null> {
  const s = await db.antiFraudSettings.findUnique({ where: { organizationId }, select: { warnOnCharges: true, warningText: true, verifyEnabled: true, autoReply: true } });
  return s?.warnOnCharges ? (s.warningText ?? defaultWarning(s.verifyEnabled && s.autoReply)) : null;
}

/** Mensagem recebida: confere se for o caso. Devolve true quando o sistema respondeu (aí robô e ausência não falam por cima). */
export async function handleAntiFraud(organizationId: string, conversationId: string, messageId: string, text: string | null): Promise<boolean> {
  if (!text) return false;
  try {
    const s = await db.antiFraudSettings.findUnique({ where: { organizationId } });
    if (!s?.verifyEnabled) return false;
    const conv = await db.whatsappConversation.findFirst({
      where: { id: conversationId, organizationId },
      select: { waId: true, botPaused: true, assignedToId: true, client: { select: { document: true, phone: true, email: true } }, botSession: { select: { state: true } } },
    });
    if (!conv) return false;
    // respondendo às perguntas do pré-atendimento, um número solto é resposta, não pedido de conferência
    const linked = Boolean(conv.client) && conv.botSession?.state !== "QUESTION";
    const items = itemsToCheck(text, { linked, document: conv.client?.document ?? null, email: conv.client?.email ?? null, phones: [conv.waId, conv.client?.phone ?? ""] });
    if (!items.length) return false;
    const since = new Date(Date.now() - 86_400_000);
    if ((await db.antiFraudCheck.count({ where: { organizationId, conversationId, createdAt: { gt: since } } })) >= MAX_CHECKS_PER_DAY) return false;
    const checked = checkItems(items, await officialChannels(organizationId, s));
    const known = checked.every((c) => c.known) && !hasUncheckable(text);
    const masked = checked.map((c) => `${maskItem(c)}${c.known ? "" : " (não reconhecido)"}`);
    let row: { id: string };
    try {
      row = await db.antiFraudCheck.create({ data: { organizationId, conversationId, messageId, known, items: masked }, select: { id: true } });
    } catch (e) {
      if (isUniqueViolation(e)) return false; // mensagem já conferida
      throw e;
    }
    let replied = false;
    let failed = false;
    if (s.autoReply && !conv.botPaused) {
      const r = await systemSendText(organizationId, conversationId, known ? replyKnown(checked.map(maskItem)) : REPLY_UNKNOWN).catch(() => null);
      replied = r?.status === "SENT";
      failed = !replied;
      if (replied) await db.antiFraudCheck.update({ where: { id: row.id }, data: { replied: true } });
    }
    const outcome = replied ? (known ? "O cliente recebeu a confirmação automática." : "O cliente recebeu “não pague ainda”.") : failed ? "A resposta automática NÃO foi enviada: responda você." : "Nada foi enviado ao cliente: responda você.";
    await db.whatsappMessage.create({ data: { organizationId, conversationId, direction: "NOTE", type: "text", status: "NOTE", body: `Selo antigolpe — ${known ? "dados reconhecidos" : "DADOS NÃO RECONHECIDOS (pode ser golpe)"}: ${masked.join("; ")}. ${outcome}` } });
    if (!known || !replied) {
      const members = await db.membership.findMany({ where: { organizationId, status: "ACTIVE", OR: [{ role: { permissions: { has: "whatsapp:manage" } } }, ...(conv.assignedToId ? [{ userId: conv.assignedToId }] : [])] }, select: { userId: true } });
      const day = new Date().toISOString().slice(0, 10);
      await notify(members.map(({ userId }) => ({ organizationId, userId, kind: "whatsapp.antifraud", title: known ? "Cliente pediu para conferir dados de pagamento" : "Possível golpe: cliente enviou dados que não são do escritório", body: outcome, link: `/atendimento?c=${conversationId}`, dedupeKey: `antifraud:${conversationId}:${known}:${day}:${userId}` }))).catch(() => 0);
    }
    return replied;
  } catch (e) {
    logger.error("antifraud.failed", { error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}
