import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { totpCode, totpStep } from "@/lib/security/totp";
import { listNotifications } from "@/server/services/notification.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { createFeedbackReport, listFeedbackReports, setFeedbackReportStatus } from "@/server/services/feedback.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { recordAppError } from "@/server/job-runs";
import { recordScreenError } from "@/server/screen-errors";
import { META, addMember, makeOrgWithOwner, makeUser } from "./helpers";

describe("reportes: erro ligado e aviso a quem pediu", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;
  const report = async (ref?: string, ctx = A.ctx) => createFeedbackReport(ctx, { kind: "PROBLEM", description: "A tela travou ao salvar.", pageUrl: "/clientes" }, null, ref);
  const row = (id: string) => db.feedbackReport.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    A = await makeOrgWithOwner("fbr-A");
    const admin = await makeUser("fbr-admin");
    const s = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(s.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("guarda a referência do erro recente e mostra o erro na lista", async () => {
    await recordAppError("ação", new Error("falhou para pessoa@exemplo.com"), "ref-abc123");
    const r = await report("ref-abc123");
    const item = (await listFeedbackReports(pc)).items.find((i) => i.id === r.id)!;
    expect(item.errorRef).toBe("ref-abc123");
    expect(item.error).toMatchObject({ source: "ação", message: "Error: falhou para [e-mail]", last7Days: 1 });
  });

  it("ignora código inexistente, velho ou malformado", async () => {
    await db.appError.create({ data: { source: "ação", message: "antigo", correlationId: "ref-velho", createdAt: new Date(Date.now() - 2 * 3_600_000) } });
    for (const ref of ["nao-existe", "ref-velho", "a b; c"]) expect((await row((await report(ref)).id)).errorRef).toBeNull();
  });

  it("erro de tela entra sem os dados da consulta", async () => {
    const err = Object.assign(new Error("Invalid invocation: { name: 'Fulano de Tal' }"), { name: "PrismaClientValidationError" });
    await recordScreenError(err, "123456789");
    expect((await db.appError.findFirstOrThrow({ where: { correlationId: "123456789" } })).message).toBe("PrismaClientValidationError");
  });

  it("avisa quem pediu uma vez só, sem a anotação interna", async () => {
    const member = await addMember(A.org.id, "LAWYER", "fbr-lawyer");
    const r = await report(undefined, member.ctx);
    const mine = async () => (await listNotifications(member.ctx)).filter((n) => n.kind === "feedback.resolved");

    await setFeedbackReportStatus(pc, r.id, "IN_PROGRESS");
    expect(await mine()).toHaveLength(0);
    await setFeedbackReportStatus(pc, r.id, "RESOLVED", "segredo interno");
    await setFeedbackReportStatus(pc, r.id, "RESOLVED");
    await setFeedbackReportStatus(pc, r.id, "OPEN");
    await setFeedbackReportStatus(pc, r.id, "RESOLVED");

    const list = await mine();
    expect(list).toHaveLength(1);
    expect(list[0]!.title).toBe("O problema que você reportou foi corrigido");
    expect(JSON.stringify(list[0])).not.toContain("segredo");
    const saved = await row(r.id);
    expect(saved.notifiedAt).not.toBeNull();
    expect(saved.notifiedEmail).toBe(false); // driver de console não entrega: não diz que mandou
  });

  it("não avisa quem já saiu do escritório", async () => {
    const gone = await addMember(A.org.id, "LAWYER", "fbr-saiu");
    const r = await report(undefined, gone.ctx);
    await db.membership.updateMany({ where: { userId: gone.user.id }, data: { status: "SUSPENDED" } });
    await setFeedbackReportStatus(pc, r.id, "RESOLVED");
    expect((await row(r.id)).notifiedAt).toBeNull();
    expect(await db.notification.count({ where: { userId: gone.user.id, kind: "feedback.resolved" } })).toBe(0);
  });
});
