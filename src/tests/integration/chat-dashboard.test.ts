import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError } from "@/lib/permissions/check";
import { sealBytes } from "@/lib/security/pfx";
import { chatDashboard } from "@/server/services/chat-dashboard.service";
import { listConversations } from "@/server/services/whatsapp.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const saved = { ...process.env };
const ago = (min: number) => new Date(Date.now() - min * 60_000);

describe("LegalOS Chat — painel de controle", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let agent: Awaited<ReturnType<typeof addMember>>;
  let ids = { mine: "", loose: "", queued: "", done: "" };

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    A = await makeOrgWithOwner("dash-a");
    B = await makeOrgWithOwner("dash-b");
    agent = await addMember(A.org.id, "ASSISTANT", "dash-ana");
    const acc = await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "t", phoneNumberId: "9310", tokenEnc: sealBytes(Buffer.from("x".repeat(30)), Buffer.alloc(32, 7)), createdById: A.owner.id, reopenAfterMinutes: 30 } });
    const queue = await db.whatsappQueue.create({ data: { organizationId: A.org.id, name: "Documentos" } });
    const mk = (waId: string, data: Record<string, unknown>) => db.whatsappConversation.create({ data: { organizationId: A.org.id, accountId: acc.id, waId, createdAt: ago(5), ...data } });
    ids = {
      mine: (await mk("5571900000001", { assignedToId: agent.user.id })).id,
      loose: (await mk("5571900000002", {})).id,
      queued: (await mk("5571900000003", { queueId: queue.id })).id,
      done: (await mk("5571900000004", {})).id,
    };
    await db.whatsappConversation.update({ where: { id: ids.mine }, data: { serviceStatus: "IN_SERVICE" } });
    await db.whatsappConversation.update({ where: { id: ids.queued }, data: { serviceStatus: "WAITING" } });
    await db.whatsappConversation.update({ where: { id: ids.done }, data: { serviceStatus: "RESOLVED" } });
    // "mine" ficou 60 min aberto antes de entrar em atendimento; "done" levou 120 min para ser resolvido.
    await db.$executeRaw`UPDATE whatsapp_service_status_events SET created_at = now() - interval '61 minutes' WHERE conversation_id = ${ids.mine}::uuid AND to_status = 'OPEN'`;
    await db.$executeRaw`UPDATE whatsapp_service_status_events SET created_at = now() - interval '1 minute' WHERE conversation_id = ${ids.mine}::uuid AND to_status = 'IN_SERVICE'`;
    await db.$executeRaw`UPDATE whatsapp_service_status_events SET created_at = now() - interval '121 minutes' WHERE conversation_id = ${ids.done}::uuid AND to_status = 'OPEN'`;
    await db.$executeRaw`UPDATE whatsapp_service_status_events SET created_at = now() - interval '1 minute' WHERE conversation_id = ${ids.done}::uuid AND to_status = 'RESOLVED'`;

    const msg = (conversationId: string, direction: "IN" | "OUT" | "NOTE", createdAt: Date, extra: Record<string, unknown> = {}) =>
      db.whatsappMessage.create({ data: { organizationId: A.org.id, conversationId, direction, status: direction === "IN" ? "RECEIVED" : "SENT", body: "oi", createdAt, ...extra } });
    await msg(ids.loose, "IN", ago(4));
    await msg(ids.loose, "IN", ago(3)); // mesma conversa, dentro do intervalo: não é novo atendimento
    await msg(ids.mine, "IN", ago(4));
    await msg(ids.mine, "OUT", ago(2), { authorId: agent.user.id });
    await msg(ids.mine, "IN", ago(1), { historical: true }); // importado: fora das contagens
    await msg(ids.mine, "NOTE", ago(1));
  });

  afterAll(async () => {
    await db.whatsappAccount.deleteMany({ where: { organizationId: A.org.id } });
    process.env = { ...saved };
  });

  it("exige gestão do Chat", async () => {
    await expect(chatDashboard(agent.ctx)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("chats não resolvidos por responsável, fila e sem responsável", async () => {
    const d = await chatDashboard(A.ctx);
    const row = (k: string) => d.unresolved.rows.find((r) => r.key === k);
    expect(row(`u:${agent.user.id}`)).toMatchObject({ inService: 1, total: 1 });
    expect(row("none")).toMatchObject({ open: 1, total: 1 });
    expect(d.unresolved.rows.find((r) => r.kind === "QUEUE" && r.name === "Documentos")).toMatchObject({ waiting: 1, total: 1 });
    expect(d.unresolved.totals).toEqual({ open: 1, inService: 1, waiting: 1, total: 3 });
    expect(d.status).toMatchObject({ open: 1, inService: 1, waiting: 1, resolved: 1, closed: 0 });
  });

  it("cada número do painel abre exatamente essas conversas na lista (mesmo recorte)", async () => {
    const pend = ["OPEN", "IN_SERVICE", "WAITING"];
    const ids_ = async (drill: Parameters<typeof listConversations>[7], queueId?: string) => (await listConversations(A.ctx, "open", undefined, queueId, undefined, undefined, undefined, drill)).map((c) => c.id).sort();
    const queue = await db.whatsappQueue.findFirstOrThrow({ where: { organizationId: A.org.id, name: "Documentos" } });
    // Ana: 1 em atendimento
    expect(await ids_({ serviceStatuses: ["IN_SERVICE"], assignedToId: agent.user.id })).toEqual([ids.mine]);
    expect(await ids_({ serviceStatuses: ["OPEN"], assignedToId: agent.user.id })).toEqual([]);
    // Ninguém delegado: sem responsável e fora de fila
    expect(await ids_({ serviceStatuses: ["OPEN"], assignedToId: null, noQueue: true })).toEqual([ids.loose]);
    expect(await ids_({ serviceStatuses: pend, assignedToId: null, noQueue: true })).toEqual([ids.loose]);
    // Fila Documentos sem responsável
    expect(await ids_({ serviceStatuses: ["WAITING"], assignedToId: null }, queue.id)).toEqual([ids.queued]);
    // Total do cabeçalho: todos os não resolvidos (o resolvido fica de fora)
    expect(await ids_({ serviceStatuses: pend })).toEqual([ids.mine, ids.loose, ids.queued].sort());
    // Fila desativada: a conversa conta como "ninguém delegado" no painel e também aparece no clique
    await db.whatsappQueue.update({ where: { id: queue.id }, data: { active: false } });
    try {
      const d = await chatDashboard(A.ctx);
      expect(d.unresolved.rows.find((r) => r.key === "none")).toMatchObject({ waiting: 1, total: 2 });
      expect(await ids_({ serviceStatuses: pend, assignedToId: null, noQueue: true })).toEqual([ids.loose, ids.queued].sort());
    } finally {
      await db.whatsappQueue.update({ where: { id: queue.id }, data: { active: true } });
    }
  });

  it("séries do período: novos chats, atendimentos, mensagens e acumulado", async () => {
    const d = await chatDashboard(A.ctx);
    expect(d.series).toHaveLength(7);
    expect(d.totals).toEqual({ newChats: 4, attendances: 2, sent: 1, received: 3 });
    expect(d.series.at(-1)!.cumulative).toBe(4);
    expect(d.heatmaps.created.flat().reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    expect(d.heatmaps.started.flat().reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
  });

  it("tempo em cada situação vem do histórico gravado pelo trigger", async () => {
    const events = await db.$queryRaw<{ to_status: string }[]>`SELECT to_status FROM whatsapp_service_status_events WHERE conversation_id = ${ids.mine}::uuid ORDER BY created_at`;
    expect(events.map((e) => e.to_status)).toEqual(["OPEN", "IN_SERVICE"]);
    const d = await chatDashboard(A.ctx);
    expect(d.timeAverages.open).toBeGreaterThan(55);
    expect(d.timeAverages.open).toBeLessThan(65);
    expect(d.timeAverages.resolve).toBeGreaterThan(115);
    expect(d.timeAverages.resolve).toBeLessThan(125);
  });

  it("não mistura escritórios", async () => {
    const d = await chatDashboard(B.ctx);
    expect(d.unresolved.totals.total).toBe(0);
    expect(d.totals).toEqual({ newChats: 0, attendances: 0, sent: 0, received: 0 });
    expect(d.users.map((u) => u.id)).not.toContain(agent.user.id);
  });
});
