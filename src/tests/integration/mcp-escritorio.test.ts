import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { handleRpc } from "@/lib/mcp/protocol";
import { OFFICE_PROFILE } from "@/lib/mcp/office-profile";
import { createEvent } from "@/server/services/agenda.service";
import type { McpPrincipal } from "@/server/services/mcp-auth.service";
import { approveProposal } from "@/server/services/rute-proposal.service";
import { setRuteFeature } from "@/server/services/rute-settings.service";
import { callTool, toolList, type ToolScope } from "@/server/services/rute-tools.service";
import { makeOrgWithOwner } from "./helpers";

const origin = { via: "API" as const, connection: "test", provider: "API" };
const READ = new Set<ToolScope>(["read"]);
const PROPOSE = new Set<ToolScope>(["propose"]);
const ALL = new Set<ToolScope>(["read", "propose", "execute"]);

describe("MCP do escritório", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let principal: McpPrincipal;
  const rpc = async (method: string, params: object = {}) => (await handleRpc(principal, { jsonrpc: "2.0", id: 1, method, params }, "escritorio"))!.result as Record<string, unknown>;
  const propose = async (name: string, args: object) => {
    const r = await callTool(a.ctx, PROPOSE, origin, name, args);
    expect(r.ok, r.text).toBe(true);
    return (r.data as { id: string }).id;
  };

  beforeAll(async () => {
    a = await makeOrgWithOwner("mcp-escritorio");
    await setRuteFeature(a.ctx, "mcp", true, { consent: true });
    await setRuteFeature(a.ctx, "proposals", true);
    principal = { id: "teste", ctx: a.ctx, scopes: ALL, connection: "teste" } as McpPrincipal;
  });

  it("o perfil é curto, só leitura e proposta, e recusa o que está fora dele", async () => {
    const tools = (await rpc("tools/list")).tools as { name: string; annotations: { destructiveHint: boolean } }[];
    expect(tools.length).toBe(OFFICE_PROFILE.size);
    expect(tools.every((t) => !t.annotations.destructiveHint)).toBe(true);
    const out = await rpc("tools/call", { name: "criar_tarefa", arguments: { title: "x", idempotencyKey: "abcdefghijkl" } });
    expect(out.isError).toBe(true);
    expect(await db.task.count({ where: { organizationId: a.org.id } })).toBe(0);
  });

  it("dinheiro, prazo e descarte não têm mais ação direta", () => {
    const direct = toolList(a.ctx, new Set<ToolScope>(["execute"])).map((t) => t.name);
    for (const n of ["criar_lancamento", "criar_contrato_honorarios", "cumprir_prazo", "atualizar_prazo", "descartar_intimacao", "marcar_intimacao_tratada"]) expect(direct, n).not.toContain(n);
  });

  it("cadastra cliente completo e atualiza processo só depois da aprovação", async () => {
    const clientProposal = await propose("propor_cliente", { name: "Cliente Fictício", phone: "(11) 90000-0000", email: "ficticio@exemplo.test", addressCity: "São Paulo", addressState: "SP" });
    const created = await approveProposal(a.ctx, clientProposal);
    expect(await db.client.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ email: "ficticio@exemplo.test", addressCity: "São Paulo" });

    const c = await db.case.create({ data: { organizationId: a.org.id, title: "Processo de teste", status: "ACTIVE", nature: "CASE", notes: "não mexer" } });
    const id = await propose("propor_atualizacao_processo", { caseId: c.id, phase: "Instrução", status: "SUSPENDED" });
    expect((await db.case.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("ACTIVE");
    await expect(approveProposal(a.ctx, id)).rejects.toThrow();
    await approveProposal(a.ctx, id, { confirmHighRisk: true });
    expect(await db.case.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ status: "SUSPENDED", phase: "Instrução", title: "Processo de teste", notes: "não mexer" });

    const party = await propose("propor_parte_processo", { caseId: c.id, role: "DEFENDANT", name: "Empresa Fictícia" });
    await approveProposal(a.ctx, party);
    expect(await db.caseParty.count({ where: { caseId: c.id, name: "Empresa Fictícia" } })).toBe(1);
  });

  it("registra resultado de audiência passada por proposta", async () => {
    const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const event = await createEvent(a.ctx, { title: "Audiência de teste", kind: "HEARING", date: day, allDay: true, startTime: "", endTime: "", location: "", description: "", caseId: "", clientId: "" });
    const pending = await callTool(a.ctx, READ, origin, "audiencias_sem_resultado", {});
    expect(pending.text).toContain(event.id);
    const id = await propose("propor_resultado_audiencia", { eventId: event.id, outcome: "HELD" });
    await approveProposal(a.ctx, id, { confirmHighRisk: true });
    expect((await db.agendaEvent.findUniqueOrThrow({ where: { id: event.id } })).outcome).toBe("HELD");
  });

  it("assinatura: recusa documento inexistente; lista, manual e link respondem", async () => {
    const bad = await callTool(a.ctx, PROPOSE, origin, "propor_assinatura", { documentId: "00000000-0000-4000-8000-000000000000", title: "Procuração", signers: [{ name: "Pessoa Fictícia", email: "p@exemplo.test" }] });
    expect(bad.status).toBe(404);
    expect((await callTool(a.ctx, READ, origin, "listar_assinaturas", {})).ok).toBe(true);
    const manual = await callTool(a.ctx, READ, origin, "como_usar_o_sistema", { q: "prazo" });
    expect(manual.text).toContain("/prazos");
    expect((await callTool(a.ctx, READ, origin, "link_para_anexar", {})).status).toBe(422);
  });

  it("quem aprova vê o antes e depois; contato não muda sem aprovação; marcador de CPF é recusado", async () => {
    const c = await db.client.create({ data: { organizationId: a.org.id, name: "Contato Antigo", type: "PERSON", phone: "11911112222" } });
    const direct = await callTool(a.ctx, new Set<ToolScope>(["execute"]), origin, "atualizar_cliente", { clientId: c.id, phone: "11933334444" });
    expect(direct.ok).toBe(false);
    const id = await propose("propor_atualizacao_cliente", { clientId: c.id, phone: "" });
    const row = await db.aiProposal.findUniqueOrThrow({ where: { id } });
    expect((row.payload as { changePreview: string }).changePreview).toBe("Telefone: 11911112222 → (apagar)");
    const masked = await callTool(a.ctx, PROPOSE, origin, "propor_atualizacao_cliente", { clientId: c.id, notes: "doc [CPF]" });
    expect(masked.status).toBe(422);
    const k = await db.case.create({ data: { organizationId: a.org.id, title: "Antes", status: "ACTIVE", nature: "CASE" } });
    const bad = await callTool(a.ctx, PROPOSE, origin, "propor_atualizacao_processo", { caseId: k.id, courtState: "ZZ" });
    expect(bad.status).toBe(422);
  });

  it("assinatura de processo sigiloso não aparece para quem não vê o processo", async () => {
    const k = await db.case.create({ data: { organizationId: a.org.id, title: "Sigiloso", status: "ACTIVE", nature: "CASE", confidential: true } });
    await db.signatureRequest.create({ data: { organizationId: a.org.id, caseId: k.id, title: "Documento reservado", kind: "OUTRO", provider: "MANUAL", signerName: "Pessoa", sentAt: new Date(), createdById: a.ctx.userId } });
    const outsider = { ...a.ctx, userId: "00000000-0000-4000-8000-000000000001", isOwner: false, roleKey: "ASSISTANT", permissions: new Set(["ai:use", "documents:read", "cases:read"] as const) } as typeof a.ctx;
    expect((await callTool(a.ctx, READ, origin, "listar_assinaturas", {})).text).toContain("Documento reservado");
    expect((await callTool(outsider, READ, origin, "listar_assinaturas", {})).text).not.toContain("Documento reservado");
  });

  it("resultado grande continua sendo JSON inteiro", async () => {
    await db.client.createMany({ data: Array.from({ length: 50 }, (_, i) => ({ organizationId: a.org.id, name: `Cliente ${i} ${"x".repeat(150)}`, type: "PERSON" as const, tags: Array.from({ length: 20 }, () => "etiqueta-comprida") })) });
    const r = await callTool(a.ctx, READ, origin, "buscar_clientes", { limit: 50 });
    expect(r.truncated).toBe(true);
    const json = r.text.slice(r.text.indexOf("\n") + 1, r.text.lastIndexOf("\n[resultado cortado"));
    expect(Array.isArray(JSON.parse(json))).toBe(true);
  });
});
