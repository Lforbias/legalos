import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { limiters } from "@/lib/security/rate-limit";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import {
  countOpenFeedbackReports,
  createFeedbackReport,
  feedbackOrganizations,
  getFeedbackAttachmentForDownload,
  listFeedbackReports,
  normalizePagePath,
  setFeedbackReportStatus,
} from "@/server/services/feedback.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { META, addMember, makeOrgWithOwner, makeUser } from "./helpers";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

describe("reportar problema / sugerir melhoria", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    A = await makeOrgWithOwner("fb-A");
    B = await makeOrgWithOwner("fb-B");
    const admin = await makeUser("fb-admin");
    const s = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(s.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("grava o reporte no escritório ativo, com o contexto e a auditoria", async () => {
    const r = await createFeedbackReport(A.ctx, {
      kind: "PROBLEM",
      description: "  A tela de prazos não carrega depois do filtro.  ",
      pageUrl: "https://outro-dominio.example/prazos?filtro=hoje#topo",
      client: { viewport: "1280x800", screen: "1440x900", timezone: "America/Sao_Paulo", language: "pt-BR" },
    });
    const row = await db.feedbackReport.findUniqueOrThrow({ where: { id: r.id } });
    expect(row.organizationId).toBe(A.org.id);
    expect(row.userId).toBe(A.owner.id);
    expect(row.status).toBe("OPEN");
    expect(row.description).toBe("A tela de prazos não carrega depois do filtro.");
    expect(row.pageUrl).toBe("/prazos?filtro=hoje"); // domínio e fragmento descartados
    expect(row.metadata).toMatchObject({ viewport: "1280x800", timezone: "America/Sao_Paulo", userAgent: "vitest", role: A.ctx.roleKey });
    const log = await db.auditLog.findFirst({ where: { action: "feedback.create", resourceId: r.id } });
    expect(log?.organizationId).toBe(A.org.id);
  });

  it("valida tipo, descrição e anexo", async () => {
    await expect(createFeedbackReport(A.ctx, { kind: "OUTRO", description: "descrição válida", pageUrl: "/" })).rejects.toThrow();
    await expect(createFeedbackReport(A.ctx, { kind: "SUGGESTION", description: "oi", pageUrl: "/" })).rejects.toThrow();
    await expect(createFeedbackReport(A.ctx, { kind: "SUGGESTION", description: "anexo inválido", pageUrl: "/" }, { name: "script.html", buffer: Buffer.from("<script>") })).rejects.toBeInstanceOf(ValidationError);
    // extensão de imagem com conteúdo que não é imagem
    await expect(createFeedbackReport(A.ctx, { kind: "SUGGESTION", description: "anexo falso", pageUrl: "/" }, { name: "captura.png", buffer: Buffer.from("não sou png") })).rejects.toBeInstanceOf(ValidationError);
  });

  it("guarda a captura de tela e só a plataforma baixa", async () => {
    const r = await createFeedbackReport(B.ctx, { kind: "SUGGESTION", description: "Seria ótimo filtrar por vara.", pageUrl: "/processos" }, { name: "captura.png", buffer: PNG });
    const a = await getFeedbackAttachmentForDownload(pc, r.id);
    expect(a.mimeType).toBe("image/png");
    expect(a.sizeBytes).toBe(PNG.length);
    expect(a.storageKey.startsWith(`${B.org.id}/`)).toBe(true);
    await expect(getFeedbackAttachmentForDownload({ userId: B.owner.id, meta: META }, r.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("só a equipe da plataforma lista e trata; escritórios não leem os reportes", async () => {
    const member = await addMember(B.org.id, "LAWYER", "fb-lawyer");
    await createFeedbackReport(member.ctx, { kind: "PROBLEM", description: "Botão de salvar sumiu no celular.", pageUrl: "/clientes" });

    for (const outsider of [A.owner.id, B.owner.id, member.user.id]) {
      const bad: PlatformCtx = { userId: outsider, meta: META };
      await expect(listFeedbackReports(bad)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(feedbackOrganizations(bad)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(countOpenFeedbackReports(bad)).rejects.toBeInstanceOf(ForbiddenError);
    }

    const all = await listFeedbackReports(pc);
    const ids = new Set(all.items.map((i) => i.organization.id));
    expect(ids.has(A.org.id) && ids.has(B.org.id)).toBe(true);

    // filtros por escritório e por tipo
    const onlyA = await listFeedbackReports(pc, { organizationId: A.org.id });
    expect(onlyA.items.length).toBeGreaterThan(0);
    expect(onlyA.items.every((i) => i.organization.id === A.org.id)).toBe(true);
    const suggestionsB = await listFeedbackReports(pc, { organizationId: B.org.id, kind: "SUGGESTION" });
    expect(suggestionsB.items.map((i) => i.description)).toEqual(["Seria ótimo filtrar por vara."]);
    const orgs = await feedbackOrganizations(pc);
    expect(orgs.find((o) => o.id === B.org.id)?.count).toBe(2);
  });

  it("muda o status com auditoria e filtra por status", async () => {
    const r = await createFeedbackReport(A.ctx, { kind: "PROBLEM", description: "Erro ao gerar boleto.", pageUrl: "/financeiro" });
    const bad: PlatformCtx = { userId: A.owner.id, meta: META };
    await expect(setFeedbackReportStatus(bad, r.id, "RESOLVED")).rejects.toBeInstanceOf(ForbiddenError);

    await setFeedbackReportStatus(pc, r.id, "IN_PROGRESS", "Reproduzido no ambiente de testes.");
    let row = await db.feedbackReport.findUniqueOrThrow({ where: { id: r.id } });
    expect(row.status).toBe("IN_PROGRESS");
    expect(row.platformNote).toBe("Reproduzido no ambiente de testes.");
    expect(row.handledById).toBe(pc.userId);
    expect(row.resolvedAt).toBeNull();

    await setFeedbackReportStatus(pc, r.id, "RESOLVED");
    row = await db.feedbackReport.findUniqueOrThrow({ where: { id: r.id } });
    expect(row.status).toBe("RESOLVED");
    expect(row.resolvedAt).not.toBeNull();
    expect(row.platformNote).toBe("Reproduzido no ambiente de testes."); // sem nota = mantém a anterior

    const pending = await listFeedbackReports(pc, { status: "PENDING", organizationId: A.org.id });
    expect(pending.items.some((i) => i.id === r.id)).toBe(false);
    const resolved = await listFeedbackReports(pc, { status: "RESOLVED", organizationId: A.org.id });
    expect(resolved.items.map((i) => i.id)).toContain(r.id);

    const log = await db.auditLog.findFirst({ where: { action: "platform.feedback.status", resourceId: r.id }, orderBy: { createdAt: "desc" } });
    expect(log?.metadata).toMatchObject({ from: "IN_PROGRESS", to: "RESOLVED" });
  });

  it("limita a quantidade de envios por pessoa", async () => {
    const member = await addMember(A.org.id, "ASSISTANT", "fb-spam");
    const key = `${A.org.id}:${member.user.id}`;
    limiters.feedbackReport.reset(key);
    let blocked: unknown = null;
    for (let i = 0; i < 50 && !blocked; i++) {
      await createFeedbackReport(member.ctx, { kind: "SUGGESTION", description: `Sugestão número ${i}`, pageUrl: "/" }).catch((e) => (blocked = e));
    }
    expect(blocked).toBeInstanceOf(ValidationError);
    expect((blocked as Error).message).toMatch(/muitos reportes/);
    limiters.feedbackReport.reset(key);
  });

  it("normaliza a página informada pelo navegador", () => {
    expect(normalizePagePath("/agenda?dia=2026-12-16")).toBe("/agenda?dia=2026-12-16");
    expect(normalizePagePath("javascript:alert(1)")).toBe("/");
    expect(normalizePagePath("//evil.example/x")).toBe("/x");
  });
});
