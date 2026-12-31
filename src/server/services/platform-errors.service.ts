/**
 * Admin do SaaS: erro do servidor com responsável e situação. Um erro dado como resolvido que volta a
 * acontecer reabre sozinho, e os reportes ligados a ele voltam para a fila.
 */
import { createHash } from "node:crypto";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { audit } from "./audit.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

export const ISSUE_STATUS = { OPEN: "Aberto", RESOLVED: "Resolvido", IGNORED: "Ignorado" } as const;
export type IssueStatus = keyof typeof ISSUE_STATUS;

export const errorFingerprint = (source: string, message: string) => createHash("sha256").update(`${source}\n${message}`).digest("hex").slice(0, 24);

/** Roda ao abrir as telas e na rotina de avisos; repetir não muda nada. */
export async function reopenReturnedErrors(): Promise<number> {
  const resolved = await db.appErrorIssue.findMany({ where: { status: "RESOLVED", resolvedAt: { not: null } } });
  let reopened = 0;
  for (const issue of resolved) {
    const again = await db.appError.findMany({ where: { source: issue.source, message: issue.message, createdAt: { gt: issue.resolvedAt! } }, select: { correlationId: true } });
    if (!again.length) continue;
    const changed = await db.appErrorIssue.updateMany({ where: { fingerprint: issue.fingerprint, status: "RESOLVED" }, data: { status: "OPEN", reopenedAt: new Date() } });
    if (!changed.count) continue;
    reopened++;
    // reportes já dados como corrigidos que apontam para esse mesmo erro
    const refs = await db.appError.findMany({ where: { source: issue.source, message: issue.message, correlationId: { not: null } }, select: { correlationId: true } });
    await db.feedbackReport.updateMany({ where: { status: "RESOLVED", errorRef: { in: refs.map((r) => r.correlationId!) } }, data: { status: "OPEN", resolvedAt: null } });
  }
  return reopened;
}

export async function errorIssues(pc: PlatformCtx) {
  await assertPlatform(pc);
  await reopenReturnedErrors();
  const rows = await db.appErrorIssue.findMany();
  return new Map(rows.map((r) => [r.fingerprint, r]));
}

export async function setErrorIssue(pc: PlatformCtx, input: { source: string; message: string; status: string; ownerName: string }) {
  await assertPlatform(pc);
  const status = Object.hasOwn(ISSUE_STATUS, input.status) ? (input.status as IssueStatus) : null;
  if (!status) throw new ValidationError("Situação inválida.");
  if (!(await db.appError.findFirst({ where: { source: input.source, message: input.message }, select: { id: true } }))) throw new NotFoundError("Erro não encontrado.");
  const fingerprint = errorFingerprint(input.source, input.message);
  const current = await db.appErrorIssue.findUnique({ where: { fingerprint } });
  const data = {
    status, ownerName: input.ownerName.trim().slice(0, 60) || null,
    // mudar só o responsável não reinicia a data: o que voltou depois da correção continua valendo
    resolvedAt: status === "RESOLVED" ? (current?.status === "RESOLVED" ? current.resolvedAt : new Date()) : null,
    ...(status === "OPEN" ? {} : { reopenedAt: null }),
  };
  await db.appErrorIssue.upsert({ where: { fingerprint }, create: { fingerprint, source: input.source, message: input.message, ...data }, update: data });
  await audit({ action: "platform.error_issue_update", userId: pc.userId, resourceType: "app_error", resourceId: fingerprint, metadata: { status }, meta: pc.meta });
}
