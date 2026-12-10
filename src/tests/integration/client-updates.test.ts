import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/server/services/chat-send.service", () => ({ sendToClient: vi.fn(async () => ({ conversationId: "c", status: "SENT", error: null })) }));

import { db } from "@/lib/db/client";
import { dismissClientUpdate, listPendingClientUpdates, refreshClientUpdates, sendClientUpdate, silentClients } from "@/server/services/client-updates.service";
import { sendToClient } from "@/server/services/chat-send.service";
import { makeOrgWithOwner } from "./helpers";

describe("cliente informado", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let caseId: string;
  let clientId: string;
  beforeAll(async () => {
    A = await makeOrgWithOwner("cli-info");
    clientId = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Maria Aparecida Souza", phone: "+5511999990000" } })).id;
    caseId = (await db.case.create({ data: { organizationId: A.org.id, title: "Maria x Empresa", number: "1000999-43.2026.5.02.0001", createdById: A.ctx.userId } })).id;
    await db.caseParty.create({ data: { organizationId: A.org.id, caseId, clientId, name: "Maria Aparecida Souza", role: "PLAINTIFF", isOurClient: true } });
    const now = new Date();
    await db.caseEvent.createMany({ data: [
      { organizationId: A.org.id, caseId, source: "IMPORTED", kind: "COURT_MOVEMENT", title: "Julgado procedente o pedido", occurredAt: now, externalKey: "court:x:1" },
      { organizationId: A.org.id, caseId, source: "IMPORTED", kind: "COURT_MOVEMENT", title: "Conclusos para decisão", occurredAt: now, externalKey: "court:x:2" },
      { organizationId: A.org.id, caseId, source: "IMPORTED", kind: "COURT_MOVEMENT", title: "Audiência de conciliação designada", occurredAt: now, externalKey: "court:x:3" },
    ] });
  });

  it("gera mensagem só para movimentação que interessa ao cliente, uma vez", async () => {
    expect(await refreshClientUpdates(A.ctx, "Escritório Teste")).toBe(2);
    expect(await refreshClientUpdates(A.ctx, "Escritório Teste")).toBe(0);
    const list = await listPendingClientUpdates(A.ctx);
    expect(list).toHaveLength(2);
    const sent = list.find((x) => /sentença/.test(x.text))!;
    expect(sent.text).toMatch(/^Olá, Maria! Aqui é da equipe do Escritório Teste/);
  });

  it("envia o texto revisado e tira da fila; dispensar também tira", async () => {
    const [a, b] = await listPendingClientUpdates(A.ctx);
    await sendClientUpdate(A.ctx, a!.id, "Olá, Maria! Texto revisado.");
    expect(vi.mocked(sendToClient)).toHaveBeenCalledWith(A.ctx, { clientId, caseId, text: "Olá, Maria! Texto revisado." }, "case");
    await dismissClientUpdate(A.ctx, b!.id);
    expect(await listPendingClientUpdates(A.ctx)).toHaveLength(0);
    await expect(sendClientUpdate(A.ctx, a!.id, "de novo")).rejects.toThrow(/já foi enviada/);
  });

  it("cliente sem mensagem enviada aparece como sem notícia", async () => {
    const s = await silentClients(A.ctx);
    expect(s.map((x) => x.name)).toContain("Maria Aparecida Souza");
  });
});
