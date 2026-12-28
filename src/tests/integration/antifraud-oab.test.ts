import { beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { limiters } from "@/lib/security/rate-limit";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { getAntiFraud, handleAntiFraud, saveAntiFraud, chargeWarning, MAX_CHECKS_PER_DAY, type AntiFraudInput } from "@/server/services/antifraud.service";
import { importFromOab, previewByOab } from "@/server/services/oab-preview.service";
import { djenItem, djenPage } from "../fixtures/djen-samples";
import { addMember, makeOrgWithOwner } from "./helpers";

// envio simulado: nenhum teste fala com o WhatsApp de verdade
const sent = vi.hoisted(() => [] as string[]);
vi.mock("@/server/services/whatsapp-transport", async (load) => ({
  ...await load<typeof import("@/server/services/whatsapp-transport")>(),
  getTransport: async () => ({ provider: "META", accountId: "x", sendText: async (_: string, body: string) => { sent.push(body); return `test-${crypto.randomUUID()}`; } }),
}));

const off: AntiFraudInput = { verifyEnabled: false, autoReply: false, warnOnCharges: false, warningText: "", pixKeys: [], phones: [] };
const cnj = (seq: string) => `${seq}-${computeCnjCheck({ sequence: seq, year: "2024", segment: "5", court: "02", origin: "0001" })}.2024.5.02.0001`;

describe("selo antigolpe", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let conversationId = "";

  beforeAll(async () => {
    A = await makeOrgWithOwner("golpe-A");
    B = await makeOrgWithOwner("golpe-B");
    const account = await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "Principal", provider: "QR", riskAckAt: new Date(), riskAckById: A.ctx.userId } });
    conversationId = (await db.whatsappConversation.create({ data: { organizationId: A.org.id, accountId: account.id, waId: "5511988887777", lastInboundAt: new Date() } })).id;
  });

  const ask = (org: string, text: string) => handleAntiFraud(org, conversationId, crypto.randomUUID(), text);
  const checks = () => db.antiFraudCheck.findMany({ where: { organizationId: A.org.id }, orderBy: { createdAt: "asc" } });

  it("nasce desligado; só quem tem permissão liga e muda os canais", async () => {
    expect(await ask(A.org.id, "pague no pix golpe@x.test")).toBe(false);
    expect(await checks()).toHaveLength(0);
    expect(await chargeWarning(A.org.id)).toBeNull();
    const lawyer = await addMember(A.org.id, "LAWYER", "golpe-law");
    await expect(saveAntiFraud(lawyer.ctx, off)).rejects.toBeInstanceOf(ForbiddenError);
    const manager = { ...A.ctx, permissions: new Set(["whatsapp:manage"]) } as typeof A.ctx;
    await expect(saveAntiFraud(manager, { ...off, pixKeys: ["golpe@x.test"] })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveAntiFraud(A.ctx, { ...off, phones: ["123"] })).rejects.toBeInstanceOf(ValidationError);
  });

  it("confere, anota e avisa a equipe sem enviar nada ao cliente", async () => {
    await saveAntiFraud(A.ctx, { ...off, verifyEnabled: true, warnOnCharges: true, pixKeys: ["financeiro@a.test"] });
    expect(await ask(A.org.id, "pague no pix golpe@x.test")).toBe(false);
    expect(await checks()).toMatchObject([{ known: false, replied: false }]);
    expect((await checks())[0]!.items.join()).not.toContain("golpe@x.test");
    expect(await db.whatsappMessage.count({ where: { conversationId, direction: "OUT" } })).toBe(0);
    expect(await db.whatsappMessage.count({ where: { conversationId, direction: "NOTE" } })).toBe(1);
    expect(await db.notification.count({ where: { organizationId: A.org.id, kind: "whatsapp.antifraud" } })).toBeGreaterThan(0);
    expect(await chargeWarning(A.org.id)).toContain("não pague");
    // a mesma mensagem não é conferida duas vezes
    const id = crypto.randomUUID();
    await handleAntiFraud(A.org.id, conversationId, id, "pix financeiro@a.test");
    await handleAntiFraud(A.org.id, conversationId, id, "pix financeiro@a.test");
    expect((await checks()).filter((c) => c.known)).toHaveLength(1);
  });

  it("com a resposta ligada, o cliente recebe “não pague ainda” ou a confirmação", async () => {
    await saveAntiFraud(A.ctx, { ...off, verifyEnabled: true, autoReply: true, pixKeys: ["financeiro@a.test"] });
    expect(await ask(A.org.id, "pix golpe@x.test")).toBe(true);
    expect(sent.at(-1)).toContain("Não pague ainda");
    expect(await ask(A.org.id, "pix financeiro@a.test")).toBe(true);
    expect(sent.at(-1)).toContain("consta nos registros");
    expect(sent).toHaveLength(2);
    await db.antiFraudCheck.deleteMany({ where: { organizationId: A.org.id } });
  });

  it("escritórios não se misturam e há limite por conversa", async () => {
    await saveAntiFraud(B.ctx, { ...off, verifyEnabled: true });
    expect(await ask(B.org.id, "pix golpe@x.test")).toBe(false);
    expect(await db.antiFraudCheck.count({ where: { organizationId: B.org.id } })).toBe(0);
    const view = await getAntiFraud(B.ctx);
    expect(view.pixKeys).toEqual([]);
    expect(view.checks).toHaveLength(0);
    for (let i = 0; i < 8; i++) await ask(A.org.id, `pix teste${i}@x.test`);
    expect(await checks()).toHaveLength(MAX_CHECKS_PER_DAY);
  });
});

describe("digite a OAB (DJEN simulado, nunca a internet)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  const n1 = cnj("0001111");
  const n2 = cnj("0002222");
  const http = async () => ({ status: 200, body: djenPage([djenItem({ id: 1, numero_processo: n1.replace(/\D/g, "") }), djenItem({ id: 2, numero_processo: n1.replace(/\D/g, "") }), djenItem({ id: 3, numero_processo: n2.replace(/\D/g, "") }), djenItem({ id: 4, ativo: false })]) });
  const oab = { oabNumber: "012345", oabUf: "sp" };

  beforeAll(async () => {
    A = await makeOrgWithOwner("oab-A");
    B = await makeOrgWithOwner("oab-B");
  });

  it("mostra os processos sem gravar nada, e exige permissão", async () => {
    const client = await addMember(A.org.id, "CLIENT", "oab-client");
    await expect(previewByOab(client.ctx, oab, { http, pauseMs: 0 })).rejects.toBeInstanceOf(ForbiddenError);
    const r = await previewByOab(A.ctx, oab, { http, pauseMs: 0 });
    expect(r.processes.map((p) => [p.number, p.publications, p.registered]).sort()).toEqual([[n1, 2, false], [n2, 1, false]]);
    expect(JSON.stringify(r)).not.toContain("content");
    expect(await db.case.count({ where: { organizationId: A.org.id } })).toBe(0);
    expect(await db.courtNotice.count({ where: { organizationId: A.org.id } })).toBe(0);
  });

  it("cadastra só os marcados, acompanha a OAB e não afeta outro escritório", async () => {
    const r = await importFromOab(A.ctx, { ...oab, numbers: [n1], follow: true }, { http, pauseMs: 0 });
    expect(r).toMatchObject({ created: 1, followed: true, followError: null });
    expect((await db.case.findMany({ where: { organizationId: A.org.id } })).map((c) => c.number)).toEqual([n1]);
    expect(await db.djenMonitor.count({ where: { organizationId: A.org.id } })).toBe(1);
    expect(await db.courtNotice.count({ where: { organizationId: A.org.id } })).toBeGreaterThan(0);
    const other = await previewByOab(B.ctx, oab, { http, pauseMs: 0 });
    expect(other.processes.every((p) => !p.registered)).toBe(true);
    expect(await db.case.count({ where: { organizationId: B.org.id } })).toBe(0);
  });

  it("limita as consultas", async () => {
    limiters.oabPreview.reset(`org:${B.org.id}`);
    limiters.oabPreview.reset(`user:${B.ctx.userId}`);
    for (let i = 0; i < 6; i++) await previewByOab(B.ctx, oab, { http, pauseMs: 0 });
    await expect(previewByOab(B.ctx, oab, { http, pauseMs: 0 })).rejects.toBeInstanceOf(ConflictError);
  });
});
