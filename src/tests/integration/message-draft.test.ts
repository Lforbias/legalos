import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/whatsapp/qr/live", async (orig) => {
  const real = await orig<typeof import("@/lib/whatsapp/qr/live")>();
  let n = 0;
  return {
    ...real,
    enqueueSend: async (_a: string, fn: (s: unknown) => Promise<unknown>) =>
      fn({ sendText: async (_w: string, body: string) => (sent.push(body), `msg-${++n}`), sendMedia: async () => `media-${++n}` }),
  };
});

import { db } from "@/lib/db/client";
import { __setAiProviderForTests, type AiProvider } from "@/lib/ai/provider";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { setOrgAiEnabled } from "@/server/services/ai.service";
import { createCase } from "@/server/services/case.service";
import { sendToClient } from "@/server/services/chat-send.service";
import { runScheduledMessages } from "@/server/services/chat-extras.service";
import { draftMovementMessage, draftTaskMessage, taskMessageView } from "@/server/services/message-draft.service";
import { assignConversation, sendMessage, startConversation, systemSendText } from "@/server/services/whatsapp.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const base = { number: "", legacyNumber: "", title: "Caso", area: "", court: "TJSP", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };

describe("rascunhos com IA e assinatura no WhatsApp — Gemini simulado", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let finance: Awaited<ReturnType<typeof addMember>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let clientId = "";
  let ownerName = "";
  let lawyerName = "";
  let open: { id: string };
  let secret: { id: string };
  const prompts: string[] = [];
  const fake: AiProvider = {
    name: "teste", model: "modelo-teste",
    async complete({ messages }) {
      prompts.push(messages[0]!.content);
      const task = messages[0]!.content.startsWith("<tarefa>");
      return { text: JSON.stringify(task ? { entendimento: "Pedir documentos.", textoCliente: "Olá! Pode nos enviar os documentos?" } : { aconteceu: "Juiz pediu documentos.", exigeAcao: "sim", acao: "Juntar.", proximoPasso: "", textoCliente: "Olá! Precisamos de documentos." }), inputTokens: 5, outputTokens: 5, model: "modelo-teste" };
    },
  };
  const task = (caseId: string | null) => db.task.create({ data: { organizationId: A.org.id, title: "Pedir RG", description: "CPF 529.982.247-25, a@b.com.br", caseId, clientId } });

  beforeAll(async () => {
    A = await makeOrgWithOwner("msg-A");
    B = await makeOrgWithOwner("msg-B");
    finance = await addMember(A.org.id, "FINANCE", "msg-fin");
    lawyer = await addMember(A.org.id, "LAWYER", "msg-adv");
    ownerName = (await db.user.findUniqueOrThrow({ where: { id: A.ctx.userId } })).name;
    lawyerName = (await db.user.findUniqueOrThrow({ where: { id: lawyer.ctx.userId } })).name;
    await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "QR", provider: "QR", riskAckAt: new Date(), isPrimary: true, enabled: true } });
    clientId = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Luciano Teste", phone: "+55 11 95555-0003" } })).id;
    open = await createCase(A.ctx, { ...base, title: "Aberto", clientId });
    secret = await createCase(A.ctx, { ...base, title: "Sigiloso", confidential: true, clientId });
    __setAiProviderForTests(fake);
  });
  afterAll(() => __setAiProviderForTests(undefined));

  it("sem consentimento nada vai para a IA; ligada, mascara, registra uso e auditoria e não envia", async () => {
    const t = await task(open.id);
    expect((await taskMessageView(A.ctx, t.id, "Escritório")).canAsk).toBe(false);
    await expect(draftTaskMessage(A.ctx, t.id)).rejects.toBeInstanceOf(ConflictError);
    expect(prompts).toHaveLength(0);
    await setOrgAiEnabled(A.ctx, true);
    const view = await taskMessageView(A.ctx, t.id, "Escritório");
    expect(view).toMatchObject({ canAsk: true, caseId: open.id });
    expect(view.targets.map((x) => x.clientId)).toEqual([clientId]);
    expect(await draftTaskMessage(A.ctx, t.id)).toEqual({ text: "Olá! Pode nos enviar os documentos?", summary: "Pedir documentos." });
    expect(prompts[0]).toContain("[CPF]");
    expect(prompts[0]).toContain("[E-MAIL]");
    expect(prompts[0]).not.toContain("529.982");
    expect(await db.aiUsage.count({ where: { organizationId: A.org.id, feature: "task_message" } })).toBe(1);
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, action: "ai.task_message" } })).toBe(1);
    expect(sent).toHaveLength(0);

    const e = await db.caseEvent.create({ data: { organizationId: A.org.id, caseId: open.id, source: "IMPORTED", kind: "COURT_MOVEMENT", title: "Despacho", description: "Juntar documentos." } });
    expect(await draftMovementMessage(A.ctx, e.id)).toMatchObject({ text: "Olá! Precisamos de documentos.", summary: expect.stringContaining("Exige ação") });
    expect(sent).toHaveLength(0);
  });

  it("sigiloso, outro escritório e sem permissão não chegam à IA", async () => {
    const before = prompts.length;
    const t = await task(secret.id);
    await expect(draftTaskMessage(A.ctx, t.id)).rejects.toThrow(/sigiloso/);
    expect((await taskMessageView(A.ctx, t.id, "Escritório")).canAsk).toBe(false);
    await expect(draftTaskMessage(B.ctx, t.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(draftTaskMessage(finance.ctx, t.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(prompts).toHaveLength(before);
  });

  it("assina com quem envia quando não há responsável, sem duplicar", async () => {
    const r = await sendToClient(A.ctx, { clientId, text: "Olá!" }, "task");
    expect(sent.at(-1)).toBe(`*${ownerName}*\nOlá!`);
    const conv = r.conversationId;
    await db.whatsappConversation.update({ where: { id: conv }, data: { assignedToId: null } });
    await sendMessage(lawyer.ctx, conv, "Bom dia");
    expect(sent.at(-1)).toBe(`*${lawyerName}*\nBom dia`);
    await db.whatsappConversation.update({ where: { id: conv }, data: { assignedToId: lawyer.ctx.userId } });
    await sendMessage(A.ctx, conv, `*${lawyerName}*\nJá assinada`);
    expect(sent.at(-1)).toBe(`*${lawyerName}*\nJá assinada`);
  });

  it("com responsável usa o nome dele; robô e Pix (sign:false) não levam nome; agendada leva", async () => {
    const conv = (await startConversation(A.ctx, { phone: "+55 11 95555-0003", clientId })).id;
    await assignConversation(A.ctx, conv, lawyer.ctx.userId);
    await sendMessage(A.ctx, conv, "*Atenção*\nLeia");
    expect(sent.at(-1)).toBe(`*${lawyerName}*\n*Atenção*\nLeia`);
    await systemSendText(A.org.id, conv, "Mensagem do robô");
    expect(sent.at(-1)).toBe("Mensagem do robô");
    await sendMessage(A.ctx, conv, "000201CODIGOPIX", { sign: false });
    expect(sent.at(-1)).toBe("000201CODIGOPIX");
    await db.whatsappExtrasSettings.upsert({ where: { organizationId: A.org.id }, create: { organizationId: A.org.id, scheduledEnabled: true }, update: { scheduledEnabled: true } });
    await db.whatsappScheduledMessage.create({ data: { organizationId: A.org.id, conversationId: conv, body: "Lembrando da reunião", sendAt: new Date(Date.now() - 1000), createdById: A.ctx.userId } });
    await runScheduledMessages();
    expect(sent.at(-1)).toBe(`*${lawyerName}*\nLembrando da reunião`);
  });
});
