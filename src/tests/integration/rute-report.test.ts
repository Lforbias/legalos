import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { callTool, type Origin, type ToolScope } from "@/server/services/rute-tools.service";
import { makeOrgWithOwner } from "./helpers";

const scopes = new Set<ToolScope>(["read"]);
const mcp: Origin = { via: "MCP", connection: "teste", provider: "teste" };
type Page = { total: number; tem_mais: boolean; itens: Record<string, unknown>[] };

describe("Relatório do dia", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: typeof A;
  const get = async (ctx: typeof A.ctx, secao: string, extra: object = {}) => {
    const r = await callTool(ctx, scopes, mcp, "relatorio_do_dia", { secao, ...extra });
    expect(r.ok, r.text).toBe(true);
    return r.data as Page;
  };

  beforeAll(async () => {
    A = await makeOrgWithOwner("rel-a");
    B = await makeOrgWithOwner("rel-b");
    for (const o of [A, B]) await db.ruteSettings.upsert({ where: { organizationId: o.org.id }, create: { organizationId: o.org.id, mcpEnabled: true }, update: { mcpEnabled: true } });
    const account = await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "QR", provider: "QR", riskAckAt: new Date(), isPrimary: true, enabled: true } });
    const conversation = await db.whatsappConversation.create({ data: { organizationId: A.org.id, accountId: account.id, waId: "5511955550001", contactName: "Fulano Teste", lastMessageAt: new Date() } });
    const old = new Date(Date.now() - 3 * 86_400_000);
    const msg = (body: string, more: object = {}) => ({ organizationId: A.org.id, conversationId: conversation.id, direction: "IN", type: "text", status: "RECEIVED", body, ...more });
    await db.whatsappMessage.createMany({ data: [msg("primeira", { createdAt: new Date(Date.now() - 60_000) }), msg("segunda"), msg("antiga", { createdAt: old }), msg("importada", { historical: true })] });
    await db.task.createMany({ data: Array.from({ length: 45 }, (_, i) => ({ organizationId: A.org.id, title: `Tarefa ${i}`, assigneeId: A.owner.id, createdById: A.owner.id })) });
  });

  it("junta as mensagens recebidas por conversa, sem as antigas nem o histórico importado", async () => {
    const r = await get(A.ctx, "mensagens");
    expect(r.total).toBe(1);
    expect(r.itens[0]).toMatchObject({ nome: "Fulano Teste", quantas: 2, ultima: "segunda" });
  });

  it("pagina até o fim, sem cortar em silêncio", async () => {
    const one = await get(A.ctx, "tarefas");
    const two = await get(A.ctx, "tarefas", { pagina: 2 });
    expect([one.total, one.itens.length, one.tem_mais, two.itens.length, two.tem_mais]).toEqual([45, 40, true, 5, false]);
  });

  it("todas as seções respondem e não mostram dados de outro escritório", async () => {
    for (const secao of ["agenda", "tarefas", "prazos", "intimacoes", "movimentacoes", "processos_novos", "mensagens"]) expect((await get(B.ctx, secao)).total).toBe(0);
  });
});
