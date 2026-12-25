import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { callTool, type Origin, type ToolScope } from "@/server/services/rute-tools.service";
import { makeOrgWithOwner } from "./helpers";

const scopes = new Set<ToolScope>(["read"]);
const mcp: Origin = { via: "MCP", connection: "teste", provider: "teste" };

describe("atendimento_ao_cliente: só o que o cliente pode saber", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: typeof A;
  let conversationId = "", sharedId = "";
  beforeAll(async () => {
    A = await makeOrgWithOwner("cli-a");
    B = await makeOrgWithOwner("cli-b");
    for (const x of [A, B]) await db.ruteSettings.upsert({ where: { organizationId: x.org.id }, create: { organizationId: x.org.id, mcpEnabled: true }, update: { mcpEnabled: true } });
    const organizationId = A.org.id;
    const client = await db.client.create({ data: { organizationId, type: "PERSON", name: "Maria Souza" } });
    const other = await db.client.create({ data: { organizationId, type: "PERSON", name: "Outro Cliente" } });
    const make = async (title: string, clientId: string, extra: object) => (await db.case.create({ data: { organizationId, title, notes: "NOTA-SECRETA", claimValue: 98765, ...extra, parties: { create: { organizationId, clientId, name: "Parte", role: "PLAINTIFF", isOurClient: true } } } })).id;
    sharedId = await make("Compartilhado", client.id, { sharedWithPortal: true });
    await make("Nao compartilhado", client.id, {});
    await make("Sigiloso", client.id, { sharedWithPortal: true, confidential: true });
    await make("De outro cliente", other.id, { sharedWithPortal: true });
    await db.caseEvent.create({ data: { organizationId, caseId: sharedId, source: "IMPORTED", kind: "DATAJUD_MOVEMENT", title: "Conclusos para despacho" } });
    await db.caseEvent.create({ data: { organizationId, caseId: sharedId, source: "INTERNAL", kind: "NOTE", title: "ESTRATEGIA-INTERNA" } });
    await db.caseEvent.create({ data: { organizationId, caseId: sharedId, source: "IMPORTED", kind: "IMPORT", title: "ANOTACAO-IMPORTADA" } });
    await db.agendaEvent.create({ data: { organizationId, caseId: sharedId, kind: "HEARING", title: "TESTEMUNHA-FRACA", description: "NAO-MOSTRAR", location: "Sala 2", startsAt: new Date(Date.now() + 86_400_000) } });
    const account = await db.whatsappAccount.create({ data: { organizationId, label: "QR", provider: "QR", riskAckAt: new Date(), isPrimary: true, enabled: true } });
    conversationId = (await db.whatsappConversation.create({ data: { organizationId, accountId: account.id, waId: "5511955550010", clientId: client.id, lastInboundAt: new Date() } })).id;
  });

  it("libera só o processo compartilhado e os dados de tribunal", async () => {
    const r = await callTool(A.ctx, scopes, mcp, "atendimento_ao_cliente", { conversationId });
    expect(r.ok, r.text).toBe(true);
    expect(r.text).toContain("Compartilhado");
    expect(r.text).toContain("Conclusos para despacho");
    expect(r.text).toContain("Sala 2");
    for (const secret of ["Nao compartilhado", "Sigiloso", "De outro cliente", "NOTA-SECRETA", "98765", "ESTRATEGIA-INTERNA", "ANOTACAO-IMPORTADA", "TESTEMUNHA-FRACA", "NAO-MOSTRAR", "Souza"]) expect(r.text).not.toContain(secret);
  });

  it("lista a conversa e não atravessa escritórios", async () => {
    expect((await callTool(A.ctx, scopes, mcp, "atendimento_ao_cliente", {})).text).toContain(conversationId);
    expect((await callTool(B.ctx, scopes, mcp, "atendimento_ao_cliente", {})).text).not.toContain(conversationId);
    expect((await callTool(B.ctx, scopes, mcp, "atendimento_ao_cliente", { conversationId })).ok).toBe(false);
  });
});
