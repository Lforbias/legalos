import { db } from "@/lib/db/client";
import { djenBase } from "@/lib/djen/client";
import { NotFoundError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { caseVisibility } from "./case.service";

/**
 * Dossiê de diligência: a prova, passo a passo, de como o escritório recebeu e tratou uma publicação — quando saiu no
 * diário, quando o LegalOS capturou (com hash de integridade e certidão oficial), quem viu, quem criou e validou o prazo.
 * Só lê o que já está registrado; não grava nada (abrir o dossiê não conta como leitura da publicação).
 */

export type DossierStep = { at: string; title: string; detail: string | null; who: string | null; proof: string | null; link: string | null };

const SOURCE: Record<string, string> = { djen: "Diário de Justiça Eletrônico Nacional (DJEN)", pje: "PJe — painel de expedientes do advogado", eproc: "eproc — lista de citações/intimações", astrea: "Importação do Astrea" };

const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

export async function noticeDossier(ctx: TenantContext, id: string) {
  assertCan(ctx, "cases:read");
  const n = await db.courtNotice.findFirst({
    where: { id, organizationId: ctx.organizationId, deletedAt: null, OR: [{ caseId: null }, { case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } }] },
    select: { id: true, title: true, content: true, courtCode: true, court: true, caseNumber: true, caseId: true, sourceSystem: true, originKind: true, officialId: true, contentHash: true, publishedAt: true, receivedAt: true, capturedAt: true, createdAt: true, firstViewedAt: true, firstViewedById: true, processedAt: true, processedById: true, status: true, discardReason: true },
  });
  if (!n) throw new NotFoundError("Publicação não encontrada.");
  const [events, deadlines, triage, kase] = await Promise.all([
    db.noticeEvent.findMany({ where: { noticeId: id, organizationId: ctx.organizationId }, orderBy: { createdAt: "asc" } }),
    db.deadline.findMany({ where: { organizationId: ctx.organizationId, sourceNoticeId: id }, orderBy: { createdAt: "asc" }, select: { id: true, title: true, dueDate: true, startDate: true, days: true, countType: true, status: true, createdAt: true, createdById: true, validatedAt: true, validatedById: true, fulfilledAt: true, responsibleId: true, calculationNote: true } }),
    db.noticeTriage.findUnique({ where: { noticeId: id }, select: { createdAt: true, source: true, days: true, countType: true, createdById: true } }),
    n.caseId ? db.case.findFirst({ where: { id: n.caseId, organizationId: ctx.organizationId }, select: { title: true, number: true } }) : null,
  ]);
  const deadlineIds = deadlines.map((d) => d.id);
  const audits = await db.auditLog.findMany({
    where: { organizationId: ctx.organizationId, OR: [{ resourceType: "court_notice", resourceId: id }, ...(deadlineIds.length ? [{ resourceType: "deadline", resourceId: { in: deadlineIds } }] : [])] },
    orderBy: { createdAt: "asc" }, take: 200, select: { action: true, userId: true, createdAt: true, resourceType: true },
  });
  const userIds = [n.firstViewedById, n.processedById, ...deadlines.flatMap((d) => [d.createdById, d.validatedById, d.responsibleId]), triage?.createdById, ...events.map((e) => e.actorId), ...audits.map((a) => a.userId)].filter((v): v is string => Boolean(v));
  const users = userIds.length ? await db.user.findMany({ where: { id: { in: [...new Set(userIds)] } }, select: { id: true, name: true, email: true } }) : [];
  const who = (uid: string | null | undefined) => (uid ? users.find((u) => u.id === uid)?.name ?? "usuário removido" : null);

  const captured = events.find((e) => e.kind === "CAPTURED");
  const cap = (captured?.data ?? {}) as Record<string, unknown>;
  const djenHash = typeof cap.djenHash === "string" && cap.djenHash ? cap.djenHash : null;
  const certidao = n.sourceSystem === "djen" && djenHash ? `${djenBase()}/comunicacao/${encodeURIComponent(djenHash)}/certidao` : null;
  const rawHash = typeof cap.rawHash === "string" ? cap.rawHash : null;

  const steps: DossierStep[] = [];
  if (n.publishedAt) steps.push({ at: n.publishedAt.toISOString(), title: n.sourceSystem === "djen" ? "Disponibilizada no Diário (DJEN)" : "Expedida pelo tribunal", detail: n.courtCode ?? n.court, who: null, proof: n.officialId ? `Identificador oficial: ${n.officialId}` : null, link: certidao });
  steps.push({ at: (n.capturedAt ?? n.createdAt).toISOString(), title: "Capturada pelo LegalOS", detail: SOURCE[n.sourceSystem ?? ""] ?? (n.sourceSystem ? `Fonte: ${n.sourceSystem}` : "Cadastro manual"), who: null, proof: [rawHash ? `Hash da resposta da fonte (SHA-256): ${rawHash}` : null, `Hash do texto guardado: ${n.contentHash}`].filter(Boolean).join(" · "), link: null });
  for (const e of events) {
    const d = (e.data ?? {}) as Record<string, unknown>;
    if (e.kind === "LINKED") steps.push({ at: e.createdAt.toISOString(), title: "Vinculada ao processo", detail: d.how === "AUTO_CNJ" ? "Automaticamente, pelo número CNJ." : "Manualmente.", who: who(e.actorId), proof: null, link: null });
    else if (e.kind === "STATUS" && typeof d.action === "string" && d.action !== "created") steps.push({ at: e.createdAt.toISOString(), title: `Situação alterada: ${d.action}`, detail: null, who: who(e.actorId), proof: null, link: null });
  }
  if (n.firstViewedAt) steps.push({ at: n.firstViewedAt.toISOString(), title: "Lida pela primeira vez no LegalOS", detail: "Leitura interna; não é ciência no tribunal.", who: who(n.firstViewedById), proof: null, link: null });
  if (triage) steps.push({ at: triage.createdAt.toISOString(), title: triage.source === "AI" ? "Análise e minuta preparadas pela IA" : "Prazo sugerido pelas regras", detail: triage.days ? `${triage.days} dias ${triage.countType === "CALENDAR" ? "corridos" : "úteis"}` : null, who: who(triage.createdById), proof: null, link: null });
  for (const d of deadlines) {
    steps.push({ at: d.createdAt.toISOString(), title: `Prazo criado: ${d.title}`, detail: `Vence em ${ymd(d.dueDate)}${d.startDate ? ` (início ${ymd(d.startDate)}${d.days ? `, ${d.days} dias ${d.countType === "CALENDAR" ? "corridos" : "úteis"}` : ""})` : ""}${d.responsibleId ? ` · responsável: ${who(d.responsibleId)}` : ""}`, who: who(d.createdById), proof: d.calculationNote, link: `/prazos/${d.id}` });
    if (d.validatedAt) steps.push({ at: d.validatedAt.toISOString(), title: `Prazo validado: ${d.title}`, detail: `Data conferida por advogado: ${ymd(d.dueDate)}`, who: who(d.validatedById), proof: null, link: null });
    if (d.fulfilledAt) steps.push({ at: d.fulfilledAt.toISOString(), title: `Prazo cumprido: ${d.title}`, detail: null, who: null, proof: null, link: null });
  }
  if (n.processedAt) steps.push({ at: n.processedAt.toISOString(), title: n.status === "DISCARDED" ? "Descartada" : "Tratada", detail: n.discardReason, who: who(n.processedById), proof: null, link: null });
  steps.sort((a, b) => a.at.localeCompare(b.at));

  return {
    notice: { id: n.id, title: n.title, content: n.content, court: n.courtCode ?? n.court, caseNumber: n.caseNumber ?? kase?.number ?? null, caseTitle: kase?.title ?? null, caseId: n.caseId, source: SOURCE[n.sourceSystem ?? ""] ?? "Cadastro manual", officialId: n.officialId, certidao },
    steps,
    auditCount: audits.length,
    generatedAt: new Date().toISOString(),
    generatedBy: who(ctx.userId),
  };
}
