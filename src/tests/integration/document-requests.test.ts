import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Nunca envia de verdade: o envio pelo WhatsApp é interceptado.
vi.mock("@/server/services/whatsapp.service", async (load) => ({
  ...(await load<typeof import("@/server/services/whatsapp.service")>()),
  systemSendText: vi.fn(async () => ({ id: "m", status: "SENT", error: null })),
  systemSendTemplate: vi.fn(async () => ({ id: "m", status: "SENT", error: null })),
}));
vi.mock("@/server/services/chat-send.service", async (load) => ({
  ...(await load<typeof import("@/server/services/chat-send.service")>()),
  sendToClient: vi.fn(async () => ({ conversationId: "00000000-0000-4000-8000-000000000001", status: "SENT", error: null })),
}));

import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { putObject } from "@/lib/storage/local-storage";
import { handleBillingReply } from "@/server/services/chat-billing.service";
import { sendToClient } from "@/server/services/chat-send.service";
import { chargeRequest, createRequest, fileMessage, listRequests, rejectMessage, runDocumentReminders, saveReminderSettings, setItem, setRemindersEnabled, setRequestReminder } from "@/server/services/document-request.service";
import { systemSendTemplate, systemSendText } from "@/server/services/whatsapp.service";
import { pngImage } from "../fixtures/images";
import { addMember, makeOrgWithOwner } from "./helpers";

// quinta-feira, 10h em São Paulo
const THU = new Date("2027-04-08T13:00:00Z");
const BEFORE = new Date("2027-04-01T13:00:00Z");

describe("documentos que se cobram sozinhos", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let clientId: string;
  let accountId: string;
  let conversationId: string;
  let requestId: string;
  let items: { pendingId: string }[];

  const run = (at = THU) => runDocumentReminders(at);
  const request = () => db.documentRequest.findUniqueOrThrow({ where: { id: requestId } });
  const incoming = async (createdAt = BEFORE) => {
    const key = `${A.org.id}/${randomUUID()}`;
    await putObject(key, pngImage());
    return (await db.whatsappMessage.create({ data: { organizationId: A.org.id, conversationId, direction: "IN", type: "image", status: "RECEIVED", mediaKey: key, mediaMime: "image/png", createdAt } })).id;
  };

  beforeAll(async () => {
    A = await makeOrgWithOwner("docs-A");
    B = await makeOrgWithOwner("docs-B");
    lawyer = await addMember(A.org.id, "LAWYER", "docs-adv");
    clientId = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Maria Souza", phone: "+5511999990000" } })).id;
    accountId = (await db.whatsappAccount.create({ data: { organizationId: A.org.id, provider: "QR", riskAckAt: new Date(), label: "Escritório", isPrimary: true, enabled: true } })).id;
    conversationId = (await db.whatsappConversation.create({ data: { organizationId: A.org.id, accountId, waId: "5511999990000", clientId } })).id;
  });

  beforeEach(async () => {
    vi.mocked(systemSendText).mockClear().mockResolvedValue({ id: "m", status: "SENT", error: null });
    await db.documentRequest.deleteMany({ where: { organizationId: A.org.id } });
    await db.whatsappMessage.deleteMany({ where: { organizationId: A.org.id } });
    await db.whatsappBillingOptout.deleteMany({ where: { organizationId: A.org.id } });
    await db.documentReminderSettings.deleteMany({ where: { organizationId: A.org.id } });
    requestId = (await createRequest(A.ctx, { clientId, title: "Trabalhista", items: ["TRCT", "Holerites", "", "TRCT"] })).id;
    await db.documentRequest.update({ where: { id: requestId }, data: { createdAt: BEFORE } });
    items = await db.documentRequestItem.findMany({ where: { requestId }, orderBy: { position: "asc" } });
  });

  const turnOn = async () => {
    await setRemindersEnabled(A.ctx, true);
    await setRequestReminder(A.ctx, requestId, true);
  };

  it("cria a lista como pendências do cliente e nasce desligado", async () => {
    expect(items).toHaveLength(2);
    expect(await db.clientPending.count({ where: { id: { in: items.map((i) => i.pendingId) }, status: "OPEN" } })).toBe(2);
    expect((await request()).remindEnabled).toBe(false);
    await run();
    await setRequestReminder(A.ctx, requestId, true); // escritório ainda desligado
    await run();
    await setRemindersEnabled(A.ctx, true);
    await setRequestReminder(A.ctx, requestId, false); // pedido desligado
    await run();
    expect(systemSendText).not.toHaveBeenCalled();
  });

  it("lembra só do que falta, uma vez, mesmo com duas rodadas ao mesmo tempo", async () => {
    await turnOn();
    await setItem(A.ctx, items[0]!.pendingId, "RECEIVED");
    await Promise.all([run(), run()]);
    await run(new Date("2027-04-08T15:00:00Z"));
    expect(systemSendText).toHaveBeenCalledTimes(1);
    const text = vi.mocked(systemSendText).mock.calls[0]![2];
    expect(text).toContain("Olá, Maria!");
    expect(text).toContain("• Holerites");
    expect(text).not.toContain("TRCT");
    expect(text).toContain("responda PARAR");
    expect((await request()).remindersSent).toBe(1);
  });

  it("respeita horário, fim de semana, intervalo e o máximo", async () => {
    await turnOn();
    await run(new Date("2027-04-08T11:00:00Z")); // 8h
    await run(new Date("2027-04-08T22:30:00Z")); // 19h30
    await run(new Date("2027-04-10T13:00:00Z")); // sábado
    await run(new Date("2027-04-02T13:00:00Z")); // 1 dia depois do pedido
    expect(systemSendText).not.toHaveBeenCalled();
    await saveReminderSettings(A.ctx, { intervalDays: 1, maxReminders: 1, sendHour: 9 });
    await run();
    await run(new Date("2027-04-12T13:00:00Z"));
    expect(systemSendText).toHaveBeenCalledTimes(1);
  });

  it("não envia a quem respondeu PARAR", async () => {
    await turnOn();
    await run();
    expect(await handleBillingReply(A.org.id, conversationId, "5511999990000", "Parar.", true)).toBe(true);
    vi.mocked(systemSendText).mockClear();
    await run(new Date("2027-04-13T13:00:00Z"));
    expect(systemSendText).not.toHaveBeenCalled();
    expect((await request()).lastSkipReason).toContain("PARAR");
    await expect(chargeRequest(A.ctx, requestId, "Olá!")).rejects.toThrow(ConflictError);
  });

  it("fora da janela de 24 h só sai com modelo aprovado", async () => {
    await db.whatsappAccount.update({ where: { id: accountId }, data: { provider: "META", phoneNumberId: `pn-${A.org.id}`, tokenEnc: "x" } });
    await turnOn();
    await run();
    expect(systemSendText).not.toHaveBeenCalled();
    expect((await request()).lastSkipReason).toContain("24 h");
    const t = await db.whatsappTemplate.create({ data: { organizationId: A.org.id, name: "docs", language: "pt_BR", status: "APPROVED", body: "{{1}} {{2}} {{3}}", variableCount: 3 } });
    await saveReminderSettings(A.ctx, { intervalDays: 3, maxReminders: 3, sendHour: 9, templateId: t.id });
    await run();
    expect(systemSendTemplate).toHaveBeenCalledWith(A.org.id, conversationId, t.id, ["Maria", "TRCT; Holerites", expect.any(String)]);
    await db.whatsappAccount.update({ where: { id: accountId }, data: { provider: "QR" } });
  });

  it("segura o lembrete enquanto há foto recebida sem conferir", async () => {
    await turnOn();
    const messageId = await incoming(new Date(THU.getTime() - 3600_000));
    await run();
    expect(systemSendText).not.toHaveBeenCalled();
    await rejectMessage(A.ctx, { pendingId: items[0]!.pendingId, messageId });
    await run();
    expect(vi.mocked(systemSendText).mock.calls[0]![2]).toContain("TRCT (a foto anterior ficou ilegível)");
  });

  it("guarda a foto na pasta do cliente e risca o item, uma única vez", async () => {
    const messageId = await incoming();
    expect((await listRequests(A.ctx, clientId, "X")).received.map((m) => m.messageId)).toEqual([messageId]);
    const input = { pendingId: items[0]!.pendingId, messageId, complete: true };
    await fileMessage(A.ctx, input);
    await expect(fileMessage(A.ctx, input)).rejects.toThrow(ConflictError);
    expect(await db.document.findMany({ where: { organizationId: A.org.id, clientId, name: "TRCT.png" } })).toHaveLength(1);
    const view = await listRequests(A.ctx, clientId, "X");
    expect(view.received).toHaveLength(0);
    expect(view.requests[0]!.items[0]).toMatchObject({ status: "DONE", files: 1 });
    expect(view.requests[0]!.missing).toBe(1);
  });

  it("cobrança no clique registra e não é repetida pela rotina no mesmo dia", async () => {
    await turnOn();
    await chargeRequest(A.ctx, requestId, "Faltam documentos.");
    expect(sendToClient).toHaveBeenCalled();
    await db.documentReminderSend.updateMany({ where: { requestId }, data: { createdAt: THU } });
    await db.documentRequest.update({ where: { id: requestId }, data: { lastReminderAt: BEFORE } });
    await run();
    expect(systemSendText).not.toHaveBeenCalled();
  });

  it("três falhas seguidas desligam o lembrete do pedido", async () => {
    await turnOn();
    vi.mocked(systemSendText).mockResolvedValue({ id: "m", status: "FAILED", error: "recusado" });
    for (const day of ["08", "09", "12", "13"]) {
      await run(new Date(`2027-04-${day}T13:00:00Z`));
    }
    expect(systemSendText).toHaveBeenCalledTimes(3);
    expect((await request()).remindEnabled).toBe(false);
  });

  it("separa escritórios, respeita permissão e sigilo", async () => {
    const messageId = await incoming();
    const pendingId = items[0]!.pendingId;
    await expect(listRequests(B.ctx, clientId, "X")).rejects.toThrow(NotFoundError);
    await expect(setRequestReminder(B.ctx, requestId, true)).rejects.toThrow(NotFoundError);
    await expect(setItem(B.ctx, pendingId, "RECEIVED")).rejects.toThrow(NotFoundError);
    await expect(fileMessage(B.ctx, { pendingId, messageId, complete: true })).rejects.toThrow(NotFoundError);
    await expect(chargeRequest(B.ctx, requestId, "Olá!")).rejects.toThrow(NotFoundError);
    await expect(createRequest(B.ctx, { clientId, title: "x", items: ["y"] })).rejects.toThrow(NotFoundError);
    await expect(setRemindersEnabled(lawyer.ctx, true)).rejects.toThrow(ForbiddenError);
    const noWrite = { ...A.ctx, permissions: new Set([...A.ctx.permissions].filter((p) => p !== "whatsapp:write")) };
    await expect(setRequestReminder(noWrite, requestId, true)).rejects.toThrow(ForbiddenError);
    const secret = await db.case.create({ data: { organizationId: A.org.id, title: "Sigiloso", confidential: true } });
    await db.documentRequest.update({ where: { id: requestId }, data: { caseId: secret.id } });
    expect((await listRequests(lawyer.ctx, clientId, "X")).requests).toHaveLength(0);
    await expect(setItem(lawyer.ctx, pendingId, "RECEIVED")).rejects.toThrow(NotFoundError);
  });

  it("o lembrete ligado num escritório não envia pelos outros", async () => {
    await setRemindersEnabled(B.ctx, true);
    await setRequestReminder(A.ctx, requestId, true);
    await run();
    expect(systemSendText).not.toHaveBeenCalled();
  });
});
