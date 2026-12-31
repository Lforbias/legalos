/**
 * Fila de aprovação de mudanças do produto.
 * Quem propõe (script `npm run aprovacoes`) só cria e conclui; aprovar ou recusar é exclusivo do
 * administrador da plataforma, pela tela /admin/aprovacoes.
 */
import { z } from "zod";
import { isRiskyChange } from "@/lib/admin/insights";
import { db } from "@/lib/db/client";
import { sendMailSafe } from "@/lib/mail/mailer";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { audit } from "./audit.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

export const proposalInputSchema = z.object({
  title: z.string().transform((t) => t.replace(/\s+/g, " ").trim()).pipe(z.string().min(5).max(160)), // vai no assunto do e-mail
  summary: z.string().trim().min(10).max(4000),
  area: z.string().trim().min(2).max(40),
});
export type ProposalInput = z.input<typeof proposalInputSchema>;

/** Cria a proposta e avisa por e-mail quando `APPROVALS_NOTIFY_EMAIL` estiver definido. */
export async function createProposal(input: ProposalInput) {
  const data = proposalInputSchema.parse(input);
  const proposal = await db.changeProposal.create({ data });
  const to = process.env.APPROVALS_NOTIFY_EMAIL?.trim();
  let emailDelivered: boolean | null = null; // null = aviso não configurado
  if (to) {
    const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
    emailDelivered = (await sendMailSafe({
      to,
      subject: `[LegalOS] Aprovar mudança: ${data.title}`,
      text: [`Área: ${data.area}`, "", data.summary, "", `Aprovar ou recusar: ${base}/admin/aprovacoes`, "", "Mensagem automática, não responda."].join("\n"),
    })).delivered;
  }
  return { ...proposal, emailDelivered };
}

/** Aprovadas e ainda não feitas, da mais antiga para a mais nova. */
export function listChangeRequests() {
  return db.changeProposal.findMany({ where: { status: "PENDING", changeRequest: { not: null } }, orderBy: { updatedAt: "asc" } });
}

export function listApprovedProposals() {
  return db.changeProposal.findMany({ where: { status: "APPROVED", OR: [{ publishAfter: null }, { publishAfter: { lte: new Date() } }] }, orderBy: { decidedAt: "asc" } });
}

/** Só conclui o que foi aprovado. */
export async function completeProposal(id: string, resultNote: string) {
  const r = await db.changeProposal.updateMany({
    where: { id, status: "APPROVED" },
    data: { status: "DONE", doneAt: new Date(), resultNote: resultNote.trim().slice(0, 4000) || null },
  });
  if (!r.count) throw new ValidationError("Só é possível concluir uma proposta aprovada.");
}

export async function listProposals(pc: PlatformCtx, search?: string) {
  await assertPlatform(pc);
  const q = search?.trim().slice(0, 80);
  const found = q ? { OR: (["title", "summary", "area", "adminNote", "resultNote"] as const).map((f) => ({ [f]: { contains: q, mode: "insensitive" as const } })) } : {};
  const back = { OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: new Date() } }] };
  const [pending, others, snoozed, adjusting] = await Promise.all([
    db.changeProposal.findMany({ where: { status: "PENDING", changeRequest: null, ...back }, orderBy: { createdAt: "asc" }, take: 100 }),
    db.changeProposal.findMany({ where: { status: { not: "PENDING" }, ...found }, orderBy: { updatedAt: "desc" }, take: 50 }),
    db.changeProposal.findMany({ where: { status: "PENDING", snoozedUntil: { gt: new Date() } }, orderBy: { snoozedUntil: "asc" }, take: 50 }),
    db.changeProposal.findMany({ where: { status: "PENDING", changeRequest: { not: null } }, orderBy: { updatedAt: "asc" }, take: 50 }),
  ]);
  return { pending, others, snoozed, adjusting };
}

export async function decideProposal(pc: PlatformCtx, id: string, decision: "APPROVED" | "REJECTED", note?: string | null, rollback?: string | null, confirmedRisk = false, publishAfter: Date | null = null) {
  await assertPlatform(pc);
  const rollbackPlan = rollback?.trim().slice(0, 2000) || null;
  if (decision === "APPROVED" && (!rollbackPlan || rollbackPlan.length < 10)) throw new ValidationError("Escreva como desfazer a mudança (pelo menos 10 letras) antes de aprovar.");
  if (decision === "APPROVED" && !confirmedRisk) {
    const p = await db.changeProposal.findUnique({ where: { id }, select: { title: true, summary: true, area: true } });
    if (p && isRiskyChange(p)) throw new ValidationError("Essa mudança mexe em dinheiro, acesso ou dados. Marque que conferiu antes de aprovar.");
  }
  const adminNote = note?.trim().slice(0, 2000) || null;
  await db.$transaction(async (tx) => {
    // condicional no status: duas abas decidindo ao mesmo tempo não se sobrescrevem
    const r = await tx.changeProposal.updateMany({
      where: { id, status: "PENDING" },
      data: { status: decision, adminNote, rollbackPlan, publishAfter: decision === "APPROVED" ? publishAfter : null, decidedById: pc.userId, decidedAt: new Date() },
    });
    if (!r.count) throw new NotFoundError("Essa proposta já foi decidida ou não existe.");
    await audit({ action: "platform.proposal.decide", userId: pc.userId, resourceType: "change_proposal", resourceId: id, metadata: { decision }, meta: pc.meta }, tx);
  });
}
