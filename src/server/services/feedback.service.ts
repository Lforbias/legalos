/**
 * Reportes de problema e sugestões de melhoria enviados pelos usuários dos escritórios.
 * Qualquer membro do escritório grava; só a equipe da plataforma (super-admin com 2FA) lista e muda o status.
 * O escritório nunca lê reportes de outro escritório (nem os seus pela interface: a lista é só da plataforma).
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { sendMailSafe } from "@/lib/mail/mailer";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { limiters } from "@/lib/security/rate-limit";
import { deleteObject, putObject } from "@/lib/storage/local-storage";
import type { TenantContext } from "@/server/context";
import {
  FEEDBACK_ATTACHMENT_EXTENSIONS,
  FEEDBACK_ATTACHMENT_MAX_BYTES,
  FEEDBACK_DESCRIPTION_MAX,
  FEEDBACK_DESCRIPTION_MIN,
  FEEDBACK_KIND_LABEL,
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
  type FeedbackStatus,
} from "@/modules/feedback/constants";
import { validErrorRef, ERROR_REF_TTL_SECONDS } from "@/modules/feedback/error-ref";
import { audit } from "./audit.service";
import { classifyFile } from "./document.service";
import { notify } from "./notification.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

const short = (max: number) => z.string().trim().max(max).optional().nullable();

export const feedbackInputSchema = z.object({
  kind: z.enum(FEEDBACK_KINDS, { message: "Escolha o tipo." }),
  description: z
    .string()
    .trim()
    .min(FEEDBACK_DESCRIPTION_MIN, "Descreva o problema ou a sugestão (mínimo de 5 caracteres).")
    .max(FEEDBACK_DESCRIPTION_MAX, `Use no máximo ${FEEDBACK_DESCRIPTION_MAX} caracteres.`),
  /** Caminho da página (com a busca); o domínio é descartado. */
  pageUrl: z.string().trim().max(1000),
  client: z
    .object({
      viewport: short(20),
      screen: short(20),
      pixelRatio: z.number().min(0).max(10).optional().nullable(),
      timezone: short(60),
      language: short(20),
      platform: short(60),
      clientTime: short(40),
      theme: short(20),
    })
    .default({}),
});
export type FeedbackInput = z.input<typeof feedbackInputSchema>;

/** Guarda só caminho + busca de uma URL interna; nada de domínio externo nem fragmento. */
export function normalizePagePath(raw: string): string {
  try {
    const u = new URL(raw, "http://legalos.local");
    const path = `${u.pathname}${u.search}`;
    return path.startsWith("/") ? path.slice(0, 500) : "/";
  } catch {
    return "/";
  }
}

/** `input` vem do formulário e é validado aqui (veja `feedbackInputSchema`). */
export async function createFeedbackReport(ctx: TenantContext, input: FeedbackInput | Record<string, unknown>, file?: { name: string; buffer: Buffer } | null, lastErrorRef?: string | null) {
  const data = feedbackInputSchema.parse(input);
  if (!limiters.feedbackReport.check(`${ctx.organizationId}:${ctx.userId}`)) {
    throw new ValidationError("Você enviou muitos reportes em pouco tempo. Tente de novo mais tarde.");
  }

  let attachment: { name: string; mime: string; size: number; key: string } | null = null;
  if (file && file.buffer.length > 0) {
    const ext = file.name.includes(".") ? file.name.split(".").pop()!.toLowerCase() : "";
    if (!(FEEDBACK_ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext)) {
      throw new ValidationError("Formato de anexo não aceito.", { file: ["Envie uma imagem (PNG, JPG, WEBP) ou um PDF."] });
    }
    const { name, mime } = classifyFile(file.name, file.buffer, FEEDBACK_ATTACHMENT_MAX_BYTES);
    attachment = { name, mime, size: file.buffer.length, key: `${ctx.organizationId}/${randomUUID()}` };
    await putObject(attachment.key, file.buffer);
  }

  const metadata = {
    ...Object.fromEntries(Object.entries(data.client).filter(([, v]) => v !== null && v !== undefined && v !== "")),
    userAgent: ctx.meta.userAgent?.slice(0, 300) ?? null,
    role: ctx.roleKey,
    correlationId: ctx.meta.correlationId ?? null,
  };

  // Só liga se o erro existe mesmo e é recente: o código vem do navegador.
  const ref = validErrorRef(lastErrorRef);
  const errorRef = ref && (await db.appError.findFirst({ where: { correlationId: ref, createdAt: { gte: new Date(Date.now() - ERROR_REF_TTL_SECONDS * 1000) } }, select: { id: true } })) ? ref : null;

  try {
    const report = await db.$transaction(async (tx) => {
      const r = await tx.feedbackReport.create({
        data: {
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          kind: data.kind,
          description: data.description,
          pageUrl: normalizePagePath(data.pageUrl),
          metadata: metadata as Prisma.InputJsonValue,
          attachmentName: attachment?.name ?? null,
          attachmentMimeType: attachment?.mime ?? null,
          attachmentSize: attachment?.size ?? null,
          attachmentKey: attachment?.key ?? null,
          errorRef,
        },
        select: { id: true, kind: true, pageUrl: true, createdAt: true },
      });
      await audit(
        { action: "feedback.create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "feedback_report", resourceId: r.id, metadata: { kind: r.kind, hasAttachment: Boolean(attachment) }, meta: ctx.meta },
        tx,
      );
      return r;
    });
    void notifyPlatform(report.id, ctx, data.kind, report.pageUrl, data.description).catch((err) =>
      logger.error("feedback.notify_failed", { error: err instanceof Error ? err.message : String(err) }),
    );
    return report;
  } catch (e) {
    if (attachment) await deleteObject(attachment.key);
    throw e;
  }
}

/** Avisa a equipe da plataforma por e-mail, se `FEEDBACK_NOTIFY_EMAIL` estiver definido. Nunca derruba o envio. */
async function notifyPlatform(id: string, ctx: TenantContext, kind: (typeof FEEDBACK_KINDS)[number], pageUrl: string, description: string) {
  const to = process.env.FEEDBACK_NOTIFY_EMAIL?.trim();
  if (!to) return;
  const org = await db.organization.findUnique({ where: { id: ctx.organizationId }, select: { name: true } });
  const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
  await sendMailSafe({
    to,
    subject: `[LegalOS] ${FEEDBACK_KIND_LABEL[kind]} — ${org?.name ?? "escritório"}`,
    text: [
      `Novo reporte (${FEEDBACK_KIND_LABEL[kind]}) de ${org?.name ?? "escritório"}.`,
      `Página: ${pageUrl}`,
      "",
      description.slice(0, 1500),
      "",
      `Ver na administração: ${base}/admin/reportes?id=${id}`,
    ].join("\n"),
  });
}

/* ---------- área da plataforma ---------- */

/** `status` ausente = todos; `"PENDING"` = abertos e em andamento. */
export type FeedbackFilters = { status?: FeedbackStatus | "PENDING"; kind?: (typeof FEEDBACK_KINDS)[number]; organizationId?: string; q?: string };

export async function listFeedbackReports(pc: PlatformCtx, f: FeedbackFilters = {}, take = 100) {
  await assertPlatform(pc);
  const where: Prisma.FeedbackReportWhereInput = {};
  if (f.status === "PENDING") where.status = { in: ["OPEN", "IN_PROGRESS"] };
  else if (f.status) where.status = f.status;
  if (f.kind) where.kind = f.kind;
  if (f.organizationId) where.organizationId = f.organizationId;
  const q = f.q?.trim().slice(0, 80);
  if (q) where.OR = [{ description: { contains: q, mode: "insensitive" } }, { pageUrl: { contains: q, mode: "insensitive" } }];
  const [total, items, counts] = await Promise.all([
    db.feedbackReport.count({ where }),
    db.feedbackReport.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take,
      select: {
        id: true, kind: true, status: true, description: true, pageUrl: true, metadata: true, createdAt: true, updatedAt: true, resolvedAt: true, platformNote: true,
        attachmentName: true, attachmentSize: true, attachmentMimeType: true, errorRef: true, notifiedAt: true, notifiedEmail: true,
        organization: { select: { id: true, name: true } },
        user: { select: { id: true, name: true, email: true } },
      },
    }),
    db.feedbackReport.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const byStatus = Object.fromEntries(FEEDBACK_STATUSES.map((s) => [s, counts.find((c) => c.status === s)?._count._all ?? 0])) as Record<FeedbackStatus, number>;
  const refs = items.flatMap((i) => (i.errorRef ? [i.errorRef] : []));
  const errors = refs.length
    ? await db.appError.findMany({ where: { correlationId: { in: refs } }, orderBy: { createdAt: "desc" }, select: { correlationId: true, source: true, message: true, createdAt: true } })
    : [];
  const same = errors.length
    ? await db.appError.groupBy({ by: ["source", "message"], where: { message: { in: errors.map((e) => e.message) }, createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } }, _count: { _all: true } })
    : [];
  return {
    total,
    byStatus,
    items: items.map((i) => {
      const e = i.errorRef ? errors.find((x) => x.correlationId === i.errorRef) : undefined;
      return { ...i, error: e ? { source: e.source, message: e.message, createdAt: e.createdAt, last7Days: same.find((s) => s.source === e.source && s.message === e.message)?._count._all ?? 0 } : null };
    }),
  };
}

/** Escritórios que já enviaram reportes (para o filtro da tela). */
export async function feedbackOrganizations(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.feedbackReport.groupBy({ by: ["organizationId"], _count: { _all: true } });
  if (!rows.length) return [];
  const orgs = await db.organization.findMany({ where: { id: { in: rows.map((r) => r.organizationId) } }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  return orgs.map((o) => ({ ...o, count: rows.find((r) => r.organizationId === o.id)?._count._all ?? 0 }));
}

export async function setFeedbackReportStatus(pc: PlatformCtx, id: string, status: FeedbackStatus, note?: string | null) {
  await assertPlatform(pc);
  const current = await db.feedbackReport.findUnique({ where: { id }, select: { id: true, status: true, organizationId: true, userId: true, kind: true, description: true, pageUrl: true } });
  if (!current) throw new NotFoundError("Reporte não encontrado.");
  const emailTo = await db.$transaction(async (tx) => {
    await tx.feedbackReport.update({
      where: { id },
      data: {
        status,
        handledById: pc.userId,
        resolvedAt: status === "RESOLVED" ? new Date() : null,
        ...(note !== undefined ? { platformNote: note?.trim() ? note.trim().slice(0, 2000) : null } : {}),
      },
    });
    await audit(
      { action: "platform.feedback.status", organizationId: current.organizationId, userId: pc.userId, resourceType: "feedback_report", resourceId: id, metadata: { from: current.status, to: status }, meta: pc.meta },
      tx,
    );
    if (status !== "RESOLVED" || current.status === "RESOLVED" || !current.userId) return null;
    // Quem saiu do escritório (ou foi desativado) não recebe.
    const member = await tx.membership.findFirst({ where: { organizationId: current.organizationId, userId: current.userId, status: "ACTIVE" }, select: { user: { select: { email: true } } } });
    if (!member) return null;
    // Marca antes de avisar: reabrir e resolver de novo (ou dois cliques) não avisa outra vez.
    const claimed = await tx.feedbackReport.updateMany({ where: { id, notifiedAt: null }, data: { notifiedAt: new Date() } });
    if (!claimed.count) return null;
    const { title, body } = resolvedNotice(current.kind, current.description);
    await notify({ organizationId: current.organizationId, userId: current.userId, kind: "feedback.resolved", title, body, link: current.pageUrl, dedupeKey: `feedback:${id}:resolved` }, tx);
    return { address: member.user.email, title, body };
  });
  if (!emailTo) return;
  const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
  const { delivered } = await sendMailSafe({
    to: emailTo.address,
    subject: `[LegalOS] ${emailTo.title}`,
    text: [emailTo.title + ".", "", emailTo.body, "", `Conferir: ${base}${current.pageUrl}`].join("\n"),
  });
  if (delivered) await db.feedbackReport.update({ where: { id }, data: { notifiedEmail: true } });
}

/** Texto do aviso: só o que a própria pessoa escreveu; a anotação interna nunca vai. */
function resolvedNotice(kind: (typeof FEEDBACK_KINDS)[number], description: string) {
  const quote = description.length > 200 ? `${description.slice(0, 200)}…` : description;
  return {
    title: kind === "PROBLEM" ? "O problema que você reportou foi corrigido" : "A melhoria que você sugeriu está no ar",
    body: `Você escreveu: “${quote}”`,
  };
}

export async function getFeedbackAttachmentForDownload(pc: PlatformCtx, id: string) {
  await assertPlatform(pc);
  const r = await db.feedbackReport.findUnique({ where: { id }, select: { attachmentKey: true, attachmentName: true, attachmentMimeType: true, attachmentSize: true } });
  if (!r?.attachmentKey || !r.attachmentName || !r.attachmentMimeType) throw new NotFoundError("Anexo não encontrado.");
  return { storageKey: r.attachmentKey, name: r.attachmentName, mimeType: r.attachmentMimeType, sizeBytes: r.attachmentSize ?? 0 };
}

export async function countOpenFeedbackReports(pc: PlatformCtx) {
  await assertPlatform(pc);
  return db.feedbackReport.count({ where: { status: { in: ["OPEN", "IN_PROGRESS"] } } });
}
