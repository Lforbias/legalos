import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as catalogRoute } from "@/app/api/v1/webhooks/events/route";
import { BOX_AVAILABLE } from "@/lib/box-retirement";
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { AUDIT_EVENT_MAP, eventsForAudit, isValidSubscription, safeMetadata, subscriptionMatches, WEBHOOK_EVENT_LIST } from "@/lib/webhooks/events";
import type { ClientInput } from "@/modules/clients/schemas";
import { createApiKey } from "@/server/services/apikey.service";
import { audit } from "@/server/services/audit.service";
import { createClient } from "@/server/services/client.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { createNotice, markProcessed } from "@/server/services/notice.service";
import { setCommitWaitsForTests } from "@/server/services/webhook-dispatch.service";
import { createWebhook, flushWebhookEmits, runWebhookDeliveries } from "@/server/services/webhook.service";
import { META, makeOrgWithOwner } from "./helpers";

async function enableMfaFor(userId: string, email: string) {
  process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  const s = await startEnrollment(userId, email);
  await confirmEnrollment(userId, totpCode(s.secret, totpStep()), META);
}

const clientInput = (name: string, document: string): ClientInput => ({
  type: "PERSON", status: "ACTIVE", name, tradeName: "", document, email: "maria.sigilo@example.test", phone: "(11) 98765-4321", birthDate: "", tags: "",
  notes: "Observação confidencial do cliente", addressZip: "", addressStreet: "Rua Secreta", addressNumber: "10", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "",
});
const noticeInput = (title: string) => ({ source: "MANUAL" as const, kind: "INTIMACAO" as const, title, content: `Conteúdo sigiloso da intimação ${title} suficiente.`, caseNumber: "", court: "", publishedAt: "", receivedAt: "2026-10-16", caseId: "" });

type Envelope = { id: string; type: string; occurredAt: string; organizationId: string; actor: { userId: string | null }; resource: { type: string; id: string | null }; data: Record<string, unknown> };

describe("webhooks de todos os eventos (auditoria → evento público)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let server: http.Server;
  let url: string;
  const hits: { headers: http.IncomingHttpHeaders; body: string }[] = [];

  const resetEndpoints = async (orgId: string) => {
    await db.webhookEndpoint.updateMany({ where: { organizationId: orgId }, data: { deletedAt: new Date(), enabled: false } });
    await db.webhookDelivery.deleteMany({ where: { organizationId: orgId } });
  };
  const deliveriesOf = (endpointId: string) => db.webhookDelivery.findMany({ where: { endpointId }, orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    setCommitWaitsForTests([20, 100, 300]);
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        hits.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
        res.end("ok");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    A = await makeOrgWithOwner("wha-A");
    B = await makeOrgWithOwner("wha-B");
    for (const o of [A, B]) {
      const u = await db.user.findUniqueOrThrow({ where: { id: o.ctx.userId } });
      await enableMfaFor(u.id, u.email);
    }
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await flushWebhookEmits();
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("curingas: validação e correspondência", async () => {
    expect(isValidSubscription("*")).toBe(true);
    expect(isValidSubscription("notice.*")).toBe(true);
    expect(isValidSubscription("client.created")).toBe(true);
    expect(isValidSubscription("inexistente.*")).toBe(false);
    expect(isValidSubscription("client.inexistente")).toBe(false);
    expect(subscriptionMatches("notice.*", "notice.processed")).toBe(true);
    expect(subscriptionMatches("notice.*", "client.created")).toBe(false);
    expect(subscriptionMatches("fee.*", "fee.charge.paid")).toBe(true);
    expect(subscriptionMatches("*", "client.created")).toBe(true);
    await expect(createWebhook(A.ctx, { name: "Ruim", url, events: ["inexistente.*"] })).rejects.toBeInstanceOf(ValidationError);
    // petition.* só vale com o módulo judicial disponível (os testes de integração o simulam ligado)
    if (BOX_AVAILABLE) expect(isValidSubscription("petition.*")).toBe(true);
    else await expect(createWebhook(A.ctx, { name: "Box", url, events: ["petition.*"] })).rejects.toThrow();
    // todo destino do mapa existe no catálogo; eventos derivados de metadados
    for (const action of Object.keys(AUDIT_EVENT_MAP)) for (const t of eventsForAudit(action, { to: "DONE", from: "TODO", insertedEvents: 1, imported: 1, statusChanged: true })) expect(WEBHOOK_EVENT_LIST).toContain(t);
    expect(eventsForAudit("task.status", { from: "TODO", to: "DONE" })).toEqual(["task.status_changed", "task.completed"]);
    expect(eventsForAudit("task.status", { from: "TODO", to: "WAITING" })).toEqual(["task.status_changed"]);
    expect(eventsForAudit("court.sync_ingest", { insertedEvents: 0 })).toEqual([]);
    expect(eventsForAudit("court.sync_ingest", { insertedEvents: 2 })).toEqual(["case.movement"]);
    expect(eventsForAudit("auth.login", {})).toEqual([]);
    // eventos que já eram emitidos diretamente não são duplicados pela auditoria
    for (const a of ["case.create", "deadline.create", "notice.create", "petition.submit"]) expect(eventsForAudit(a, {})).toEqual([]);
  });

  it("notice.* recebe notice.processed quando a intimação é tratada (depois da transação confirmada)", async () => {
    await resetEndpoints(A.org.id);
    const w = await createWebhook(A.ctx, { name: "Intimações", url, events: ["notice.*"] });
    const n = await createNotice(A.ctx, noticeInput(`Proc-${randomUUID().slice(0, 6)}`));
    await markProcessed(A.ctx, n.id);
    await flushWebhookEmits();
    const ds = await deliveriesOf(w.id);
    const processed = ds.filter((d) => d.eventType === "notice.processed");
    expect(processed).toHaveLength(1);
    const p = processed[0]!.payload as Envelope;
    expect(p).toMatchObject({ type: "notice.processed", organizationId: A.org.id, actor: { userId: A.ctx.userId }, resource: { type: "court_notice", id: n.id } });
    expect(Date.parse(p.occurredAt)).not.toBeNaN();
    expect(JSON.stringify(p)).not.toContain("sigiloso");
    expect(ds.every((d) => d.eventType.startsWith("notice."))).toBe(true);
  });

  it("* recebe client.created, sem vazar CPF, contatos, nomes ou anotações; entrega assinada chega ao destino", async () => {
    await resetEndpoints(A.org.id);
    const all = await createWebhook(A.ctx, { name: "Tudo", url, events: ["*"] });
    const onlyTasks = await createWebhook(A.ctx, { name: "Só tarefas", url, events: ["task.*"] });
    const exact = await createWebhook(A.ctx, { name: "Só cliente", url, events: ["client.created"] });
    const other = await createWebhook(B.ctx, { name: "Outro escritório", url, events: ["*"] });
    const c = await createClient(A.ctx, clientInput("Maria Sigilosa", "529.982.247-25"));
    await flushWebhookEmits();
    const [dAll, dTasks, dExact, dOther] = await Promise.all([deliveriesOf(all.id), deliveriesOf(onlyTasks.id), deliveriesOf(exact.id), deliveriesOf(other.id)]);
    expect(dAll.map((d) => d.eventType)).toEqual(["client.created"]);
    expect(dExact.map((d) => d.eventType)).toEqual(["client.created"]);
    expect(dTasks).toHaveLength(0);
    expect(dOther).toHaveLength(0);
    const p = dAll[0]!.payload as Envelope;
    expect(p.resource).toEqual({ type: "client", id: c.id });
    expect(p.data).toEqual({ type: "PERSON" });
    const raw = JSON.stringify(p);
    for (const leaked of ["529.982.247-25", "52998224725", "maria.sigilo", "98765", "Maria Sigilosa", "confidencial", "Rua Secreta"]) expect(raw).not.toContain(leaked);

    hits.length = 0;
    const r = await runWebhookDeliveries();
    expect(r.succeeded).toBeGreaterThanOrEqual(2);
    const delivered = hits.map((h) => JSON.parse(h.body) as Envelope).filter((b) => b.type === "client.created");
    expect(delivered.length).toBeGreaterThanOrEqual(2);
    expect(hits.every((h) => /^t=\d+,v1=[0-9a-f]{64}$/.test(String(h.headers["x-legalos-signature"])))).toBe(true);
  });

  it("carga segura: chaves sensíveis somem e documentos/e-mails em texto são mascarados", () => {
    const safe = safeMetadata({
      password: "x", token: "y", cpf: "52998224725", cnpj: "11222333000181", document: "529.982.247-25", email: "a@b.com", phone: "11999999999",
      content: "texto do documento", notes: "anotação", name: "Fulano", fileName: "rg-fulano.pdf", apiKey: "k",
      clientId: "uuid-1", status: "DONE", fields: ["document", "email"], free: "Contato 529.982.247-25 fulano@x.com", amount: 10, nested: { secret: "s", ok: 1 },
    });
    expect(safe).toEqual({ clientId: "uuid-1", status: "DONE", fields: ["document", "email"], free: "Contato [CPF] [E-MAIL]", amount: 10, nested: { ok: 1 } });
  });

  it("falha ao emitir nunca derruba a gravação auditada", async () => {
    await resetEndpoints(A.org.id);
    const w = await createWebhook(A.ctx, { name: "Tudo", url, events: ["*"] });
    vi.spyOn(db.webhookDelivery, "createMany").mockRejectedValue(new Error("banco de webhooks fora do ar"));
    const c1 = await createClient(A.ctx, clientInput("Cliente Um", ""));
    await expect(flushWebhookEmits()).resolves.toBeUndefined();
    vi.restoreAllMocks();
    vi.spyOn(db.webhookEndpoint, "findMany").mockRejectedValue(new Error("consulta falhou"));
    const { invalidateWebhookSubscriptions } = await import("@/server/services/webhook-dispatch.service");
    invalidateWebhookSubscriptions(A.org.id);
    const c2 = await createClient(A.ctx, clientInput("Cliente Dois", ""));
    await expect(flushWebhookEmits()).resolves.toBeUndefined();
    vi.restoreAllMocks();
    for (const c of [c1, c2]) {
      expect(await db.client.findUnique({ where: { id: c.id } })).not.toBeNull();
      expect(await db.auditLog.count({ where: { action: "client.create", resourceId: c.id } })).toBe(1);
    }
    expect(await deliveriesOf(w.id)).toHaveLength(0);
  });

  it("transação desfeita não gera evento", async () => {
    await resetEndpoints(A.org.id);
    const w = await createWebhook(A.ctx, { name: "Tudo", url, events: ["*"] });
    const fakeId = randomUUID();
    await expect(
      db.$transaction(async (tx) => {
        await audit({ action: "client.create", organizationId: A.org.id, userId: A.ctx.userId, resourceType: "client", resourceId: fakeId, metadata: { type: "PERSON" } }, tx);
        throw new Error("desfaz");
      }),
    ).rejects.toThrow("desfaz");
    await flushWebhookEmits();
    expect(await deliveriesOf(w.id)).toHaveLength(0);
    // ações negadas e ações sem evento público também não geram entrega
    await audit({ action: "client.create", organizationId: A.org.id, userId: A.ctx.userId, resourceType: "client", resourceId: fakeId, result: "DENIED" });
    await audit({ action: "auth.login", organizationId: A.org.id, userId: A.ctx.userId });
    await flushWebhookEmits();
    expect(await deliveriesOf(w.id)).toHaveLength(0);
  });

  it("GET /api/v1/webhooks/events devolve o catálogo agrupado com exemplos (exige chave)", async () => {
    const key = (await createApiKey(A.ctx, { name: "Catálogo", scopes: ["tools:read"] })).token;
    const req = (token?: string) => new Request("http://localhost/api/v1/webhooks/events", { headers: token ? { authorization: `Bearer ${token}` } : {} });
    expect((await catalogRoute(req(), { params: Promise.resolve({}) })).status).toBe(401);
    const res = await catalogRoute(req(key), { params: Promise.resolve({}) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { groups: { key: string; wildcard: string; events: { type: string; sample: Envelope }[] }[] } };
    const notice = body.data.groups.find((g) => g.key === "notice")!;
    expect(notice.wildcard).toBe("notice.*");
    const ev = notice.events.find((e) => e.type === "notice.processed")!;
    expect(ev.sample).toMatchObject({ type: "notice.processed", resource: { type: "court_notice" } });
    expect(body.data.groups.some((g) => g.key === "petition")).toBe(BOX_AVAILABLE);
    expect(body.data.groups.find((g) => g.key === "client")!.events.map((e) => e.type)).toContain("client.created");
  });
});
