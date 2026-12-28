import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { alertCounts, alertItems, availableAlertTabs } from "@/server/services/insights.service";
import { createSignature, listSignatures, overdueSignatures, registerReminder, resolveSignature, signatureCounts } from "@/server/services/signature.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const H = 3_600_000;

describe("Assinaturas — pedidos, tempo e alerta", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let reader: Awaited<ReturnType<typeof addMember>>;
  let clientId: string;
  let caseId: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("sig-a");
    B = await makeOrgWithOwner("sig-b");
    await db.role.create({ data: { organizationId: A.org.id, key: "SO_LEITURA_TESTE", name: "Só leitura", permissions: ["members:read", "clients:read", "cases:read", "documents:read"] } });
    reader = await addMember(A.org.id, "SO_LEITURA_TESTE", "sig-leitor");
    clientId = (await db.client.create({ data: { organizationId: A.org.id, name: "Maria da Silva", type: "PERSON" } })).id;
    caseId = (await db.case.create({ data: { organizationId: A.org.id, title: "Ação Maria", status: "ACTIVE" } })).id;
  });

  const backdate = (id: string, hours: number) => db.signatureRequest.update({ where: { id }, data: { sentAt: new Date(Date.now() - hours * H) } });

  it("cria pedido ligado ao cliente/processo e registra no histórico do processo", async () => {
    const r = await createSignature(A.ctx, { title: "Procuração ad judicia — Maria", kind: "PROCURACAO", signerName: "Maria da Silva", clientId, caseId, remindAfterHours: 72 });
    const rows = await listSignatures(A.ctx, { caseId });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: r.id, status: "PENDING", kind: "PROCURACAO", remindAfterHours: 72, client: { name: "Maria da Silva" } });
    const ev = await db.caseEvent.findFirst({ where: { caseId, kind: "SIGNATURE_SENT" } });
    expect(ev?.title).toContain("Procuração ad judicia");
  });

  it("valida: nome, signatário, dono e link https", async () => {
    await expect(createSignature(A.ctx, { title: "x", signerName: "Maria", clientId })).rejects.toBeInstanceOf(ValidationError);
    await expect(createSignature(A.ctx, { title: "Contrato", signerName: "", clientId })).rejects.toBeInstanceOf(ValidationError);
    await expect(createSignature(A.ctx, { title: "Contrato", signerName: "Maria" })).rejects.toBeInstanceOf(ValidationError); // sem cliente nem processo
    await expect(createSignature(A.ctx, { title: "Contrato", signerName: "Maria", clientId, documentUrl: "http://inseguro.test/doc" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createSignature(A.ctx, { title: "Contrato", signerName: "Maria", clientId: B.org.id })).rejects.toBeTruthy();
  });

  it("alerta: só aparece depois do prazo de cobrança; some ao assinar", async () => {
    const r = await createSignature(A.ctx, { title: "Contrato de honorários — Maria", kind: "CONTRATO", signerName: "Maria da Silva", clientId, remindAfterHours: 24 });
    expect((await overdueSignatures(A.ctx)).total).toBe(0);
    expect((await alertCounts(A.ctx)).assinaturas).toBe(0);

    await backdate(r.id, 30); // passou de 24 h
    expect((await overdueSignatures(A.ctx)).total).toBe(1);
    expect((await alertCounts(A.ctx)).assinaturas).toBe(1);
    const items = await alertItems(A.ctx, "assinaturas");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ action: "Cobrar assinatura", tone: "warning" });
    expect(items[0]!.title).toContain("Contrato de honorários");
    expect(items[0]!.badge).toBe("enviado há 30 h");

    await backdate(r.id, 60); // mais que o dobro do prazo
    expect((await alertItems(A.ctx, "assinaturas"))[0]!.tone).toBe("danger");

    await resolveSignature(A.ctx, r.id, { outcome: "SIGNED", signedUrl: "https://drive.google.com/file/d/abc/view" });
    expect((await alertCounts(A.ctx)).assinaturas).toBe(0);
    const [done] = await listSignatures(A.ctx, { status: "SIGNED" });
    expect(done).toMatchObject({ status: "SIGNED", signedUrl: "https://drive.google.com/file/d/abc/view" });
    expect(done!.resolvedAt).toBeTruthy();
    await expect(resolveSignature(A.ctx, r.id, { outcome: "CANCELED" })).rejects.toBeInstanceOf(ValidationError); // já encerrado
  });

  it("cobrar de novo reinicia o prazo sem apagar a data de envio", async () => {
    const r = await createSignature(A.ctx, { title: "Declaração de hipossuficiência", kind: "DECLARACAO", signerName: "Maria", clientId, remindAfterHours: 24 });
    await backdate(r.id, 30);
    const before = (await db.signatureRequest.findUniqueOrThrow({ where: { id: r.id } })).sentAt;
    expect((await overdueSignatures(A.ctx)).rows.map((x) => x.id)).toContain(r.id);
    await registerReminder(A.ctx, r.id);
    const after = await db.signatureRequest.findUniqueOrThrow({ where: { id: r.id } });
    expect(after.sentAt.getTime()).toBe(before.getTime());
    expect(after.remindersCount).toBe(1);
    expect((await overdueSignatures(A.ctx)).rows.map((x) => x.id)).not.toContain(r.id);
    const counts = await signatureCounts(A.ctx);
    expect(counts.pending).toBeGreaterThanOrEqual(2);
  });

  it("recusada e cancelada saem do alerta; filtro 'atrasadas' e isolamento entre escritórios", async () => {
    const r = await createSignature(A.ctx, { title: "Procuração recusada", signerName: "João", clientId, remindAfterHours: 24 });
    await backdate(r.id, 48);
    expect((await listSignatures(A.ctx, { status: "overdue" })).map((x) => x.id)).toContain(r.id);
    await resolveSignature(A.ctx, r.id, { outcome: "REFUSED" });
    expect((await listSignatures(A.ctx, { status: "overdue" })).map((x) => x.id)).not.toContain(r.id);
    expect(await listSignatures(B.ctx)).toHaveLength(0);
    await expect(resolveSignature(B.ctx, r.id, { outcome: "SIGNED" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(registerReminder(B.ctx, r.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("perfil sem permissão de escrita lê, mas não cria nem encerra", async () => {
    expect(availableAlertTabs(reader.ctx).some((t) => t.key === "assinaturas")).toBe(true);
    await expect(createSignature(reader.ctx, { title: "Procuração", signerName: "Maria", clientId })).rejects.toBeInstanceOf(ForbiddenError);
    const [any] = await listSignatures(A.ctx, { status: "PENDING" });
    if (any) await expect(resolveSignature(reader.ctx, any.id, { outcome: "SIGNED" })).rejects.toBeInstanceOf(ForbiddenError);
  });
});
