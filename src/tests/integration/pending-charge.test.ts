import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/server/services/chat-send.service", async (load) => ({
  ...await load<typeof import("@/server/services/chat-send.service")>(),
  sendToClient: vi.fn(async () => ({ conversationId: "c", status: "SENT", error: null })),
}));

import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { sendToClient } from "@/server/services/chat-send.service";
import { chargePending, pendingCharges } from "@/server/services/pending-charge.service";
import { addMember, makeOrgWithOwner } from "./helpers";

describe("cobrança de pendência pelo WhatsApp", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let clientId: string;
  let open: string;
  let secret: string;
  const pending = (title: string, extra: { caseId?: string; status?: string } = {}) =>
    db.clientPending.create({ data: { organizationId: A.org.id, clientId, title, ...extra } }).then((r) => r.id);
  const view = async (ctx = A.ctx) => pendingCharges(ctx, clientId, "Escritório Teste");

  beforeAll(async () => {
    A = await makeOrgWithOwner("cobra-A");
    B = await makeOrgWithOwner("cobra-B");
    lawyer = await addMember(A.org.id, "LAWYER", "cobra-adv");
    clientId = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Maria Souza", phone: "+5511999990000" } })).id;
    await db.whatsappAccount.create({ data: { organizationId: A.org.id, provider: "QR", riskAckAt: new Date(), label: "Escritório", isPrimary: true, enabled: true } });
    const k = await db.case.create({ data: { organizationId: A.org.id, title: "Sigiloso", confidential: true } });
    open = await pending("Enviar o RG");
    secret = await pending("Enviar o laudo", { caseId: k.id });
  });

  it("prepara o texto, envia só com o clique e registra a última cobrança", async () => {
    const before = (await view()).get(open)!;
    expect(before.target).toMatchObject({ blockedReason: null });
    expect(before.target!.suggested).toContain('Olá, Maria! Aqui é da equipe do Escritório Teste. Ainda estamos aguardando: "Enviar o RG"');
    expect(before.lastAt).toBeNull();
    expect(sendToClient).not.toHaveBeenCalled();
    await chargePending(A.ctx, open, "Olá, Maria! Falta o RG.");
    expect(sendToClient).toHaveBeenCalledWith(A.ctx, { clientId, caseId: null, text: "Olá, Maria! Falta o RG." }, "pending");
    const after = (await view()).get(open)!;
    expect(after.lastAt).toBeInstanceOf(Date);
    expect(after.lastBy).toBeTruthy();
  });

  it("envio que falhou não conta como cobrança", async () => {
    const id = await pending("Enviar comprovante");
    vi.mocked(sendToClient).mockResolvedValueOnce({ conversationId: "c", status: "FAILED", error: "sem conexão" });
    await chargePending(A.ctx, id, "Olá!");
    expect((await view()).get(id)!.lastAt).toBeNull();
  });

  it("respeita sigilo, outro escritório, situação e permissão", async () => {
    expect((await view(lawyer.ctx)).get(secret)!.target).toBeNull();
    await expect(chargePending(lawyer.ctx, secret, "Olá!")).rejects.toThrow(NotFoundError);
    await expect(chargePending(B.ctx, open, "Olá!")).rejects.toThrow(NotFoundError);
    const done = await pending("Já fez", { status: "CLIENT_DONE" });
    expect((await view()).get(done)!.target).toBeNull();
    await expect(chargePending(A.ctx, done, "Olá!")).rejects.toThrow(ConflictError);
    const noSend = { ...A.ctx, permissions: new Set([...A.ctx.permissions].filter((p) => p !== "whatsapp:write")) };
    expect((await view(noSend)).get(open)!.target).toBeNull();
    await expect(chargePending(noSend, open, "Olá!")).rejects.toThrow(ForbiddenError);
  });

  it("não envia a quem pediu para não receber, mesmo sem o nono dígito", async () => {
    vi.mocked(sendToClient).mockClear();
    await db.whatsappBillingOptout.create({ data: { organizationId: A.org.id, waId: "551199990000" } });
    expect((await view()).get(open)!.target!.blockedReason).toBe("O cliente pediu para não receber mensagens.");
    await expect(chargePending(A.ctx, open, "Olá!")).rejects.toThrow(ConflictError);
    expect(sendToClient).not.toHaveBeenCalled();
  });
});
