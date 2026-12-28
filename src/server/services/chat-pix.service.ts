import { conversationVisibility } from "./chat-visibility";
import QRCode from "qrcode";
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError } from "@/lib/permissions/check";
import { formatMoneyBR } from "@/lib/validation/money";
import { assertCan, type TenantContext } from "@/server/context";
import { chargeWarning } from "./antifraud.service";
import { audit } from "./audit.service";
import { createPixCharge } from "./fee-pix-itau.service";
import { sendFile, sendMessage } from "./whatsapp.service";

const fmtDate = (d: Date, tz: string) => d.toLocaleString("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * Envia o Pix de um honorário pela conversa do WhatsApp: a imagem do QR Code (com valor e validade na legenda)
 * e, em seguida, o Pix Copia e Cola sozinho numa mensagem, para o cliente copiar com um toque.
 * Reaproveita o Pix em aberto do lançamento; se não houver, gera um Pix imediato no Itaú com o prazo do painel.
 * Só para lançamento do MESMO cliente vinculado à conversa.
 */
export async function sendPixToConversation(ctx: TenantContext, conversationId: string, entryId: string) {
  assertCan(ctx, "whatsapp:write");
  assertCan(ctx, "finance:write");
  const conv = await db.whatsappConversation.findFirst({ where: { AND: [{ id: conversationId, organizationId: ctx.organizationId }, conversationVisibility(ctx)] }, select: { id: true, clientId: true } });
  if (!conv) throw new NotFoundError("Conversa não encontrada.");
  if (!conv.clientId) throw new ConflictError("Vincule a conversa a um cliente antes de enviar o Pix.");
  const entry = await db.financeEntry.findFirst({ where: { id: entryId, organizationId: ctx.organizationId, kind: "RECEIVABLE", canceledAt: null }, select: { id: true, clientId: true, description: true, status: true } });
  if (!entry) throw new NotFoundError("Lançamento a receber não encontrado.");
  if (entry.clientId !== conv.clientId) throw new ConflictError("Este lançamento é de outro cliente; o Pix não foi enviado.");
  if (entry.status !== "OPEN" && entry.status !== "PARTIAL") throw new ConflictError("Só dá para cobrar lançamento em aberto.");

  const now = new Date();
  const openCharge = () => db.feePixCharge.findFirst({
    where: { organizationId: ctx.organizationId, entryId, status: "PENDING", pixCopiaECola: { startsWith: "000201" }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    orderBy: { createdAt: "desc" },
  });
  let charge = await openCharge();
  let created = false;
  if (!charge) {
    await createPixCharge(ctx, entryId, "COB");
    charge = await openCharge();
    created = true;
  }
  if (!charge) throw new ConflictError("O Pix não ficou pronto. Abra o lançamento e confira.");

  const emv = charge.pixCopiaECola;
  const png = await QRCode.toBuffer(emv, { type: "png", errorCorrectionLevel: "M", margin: 2, width: 480 });
  const caption = [
    `Pix de ${formatMoneyBR(charge.value.toString())} — ${entry.description}`,
    charge.expiresAt ? `Válido até ${fmtDate(charge.expiresAt, ctx.timezone)}.` : null,
    "Aponte a câmera do app do seu banco para o QR Code ou use o Pix Copia e Cola da próxima mensagem.",
    await chargeWarning(ctx.organizationId),
  ].filter(Boolean).join("\n");

  const img = await sendFile(ctx, conversationId, { name: "pix.png", buffer: png }, caption, { generated: true });
  const txt = await sendMessage(ctx, conversationId, emv, { sign: false });
  await audit({ action: "whatsapp.send_pix", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "finance_entry", resourceId: entryId, metadata: { conversationId, chargeId: charge.id, created, imageStatus: img.status, textStatus: txt.status }, meta: ctx.meta });
  const failed = [img, txt].find((m) => m.status === "FAILED");
  return { chargeId: charge.id, created, status: failed ? "FAILED" : img.status, error: failed?.error ?? null };
}
