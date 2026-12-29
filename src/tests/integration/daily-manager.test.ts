import { afterEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { __setAiProviderForTests } from "@/lib/ai/provider";
import { dailyManagerReport, resolveDailyItem, saveDailyManagerSettings, startDailyRun, startDueDailyRuns } from "@/server/services/daily-manager.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const seen: string[] = [];
function fakeAi(answer: Record<string, unknown>) {
  __setAiProviderForTests({
    name: "fake", model: "fake",
    async complete(input) {
      seen.push(input.messages[0]!.content);
      return { text: JSON.stringify(answer), inputTokens: 10, outputTokens: 10, model: "fake" };
    },
  });
}
const OFFICE = { pendencia_de: "ESCRITORIO", resumo: "Cliente perguntou do processo.", o_que_fazer: "responder sobre o andamento", passos: "Verificar e responder.", sugestao_resposta: "Boa tarde! Vou verificar.", excecao: "", memoria: "Quer saber do processo.", caso_id: "", arquivar: false };

async function setup(label: string, confidential = false) {
  const a = await makeOrgWithOwner(label);
  const org = a.org.id;
  await db.organization.update({ where: { id: org }, data: { aiEnabled: true } });
  const account = await db.whatsappAccount.create({ data: { organizationId: org, label: "Escritório", provider: "QR", riskAckAt: new Date() } });
  const client = await db.client.create({ data: { organizationId: org, type: "PERSON", name: "Maria Souza", document: "12345678909" } });
  const kase = await db.case.create({ data: { organizationId: org, title: "Maria x Empresa", confidential, parties: { create: { organizationId: org, clientId: client.id, role: "PLAINTIFF", name: client.name, isOurClient: true } } } });
  const conv = await db.whatsappConversation.create({ data: { organizationId: org, accountId: account.id, waId: "5571999990000", clientId: client.id, caseId: kase.id, lastMessageAt: new Date() } });
  await db.whatsappMessage.create({ data: { organizationId: org, conversationId: conv.id, direction: "IN", status: "RECEIVED", body: "Meu CPF é 123.456.789-09, como está o processo?" } });
  await saveDailyManagerSettings(a.ctx, { enabled: true, runAt: "00:00", fallbackAssigneeId: a.ctx.userId, manual: "Manual de teste.", guide: "Guia de teste.", chaseAfterDays: 15 });
  return { ...a, kase, conv };
}
async function newMessage(a: Awaited<ReturnType<typeof setup>>, body: string) {
  await db.whatsappMessage.create({ data: { organizationId: a.org.id, conversationId: a.conv.id, direction: "IN", status: "RECEIVED", body } });
  await db.whatsappConversation.update({ where: { id: a.conv.id }, data: { lastMessageAt: new Date(), lastInboundAt: new Date() } });
}
const run = async (ctx: Parameters<typeof startDailyRun>[0], now?: Date) => (await startDailyRun(ctx, now)).work();

afterEach(() => { __setAiProviderForTests(undefined); seen.length = 0; });

describe("Gestor diário", () => {
  it("cria a tarefa com sugestão, cobra sem duplicar e nunca envia mensagem", async () => {
    const a = await setup("gestor");
    fakeAi(OFFICE);
    await run(a.ctx);
    const where = { organizationId: a.org.id };
    const tasks = await db.task.findMany({ where, include: { comments: true } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ caseId: a.kase.id, assigneeId: a.ctx.userId });
    expect(tasks[0]!.title).toContain("MARIA SOUZA – responder sobre o andamento – origem WhatsApp");
    expect(tasks[0]!.comments[0]!.body).toContain("SUGESTÃO DE RESPOSTA");
    expect(seen[0]).not.toContain("123.456.789-09");

    await run(a.ctx, new Date(Date.now() + 86_400_000));
    expect(await db.task.count({ where })).toBe(1);
    const comments = await db.taskComment.findMany({ where, orderBy: { createdAt: "asc" } });
    expect(comments).toHaveLength(2);
    expect(comments[1]!.body).toContain("COBRANÇA");

    // Concluída a tarefa, não volta sem mensagem nova.
    await db.task.update({ where: { id: tasks[0]!.id }, data: { status: "DONE" } });
    expect((await dailyManagerReport(a.ctx))!.items).toHaveLength(0);
    await run(a.ctx, new Date(Date.now() + 2 * 86_400_000));
    expect(await db.task.count({ where })).toBe(1);
    await newMessage(a, "E então?");
    await run(a.ctx, new Date(Date.now() + 3 * 86_400_000));
    expect(await db.task.count({ where })).toBe(2);

    expect(await db.whatsappMessage.count({ where: { ...where, direction: "OUT" } })).toBe(0);
    const report = await dailyManagerReport(a.ctx);
    expect(report!.run.status).toBe("DONE");
    expect(report!.items[0]!.suggestion).toBe("Boa tarde! Vou verificar.");
  });

  it("contato novo vira oportunidade, cliente sumido é cobrado uma vez e data combinada vira tarefa", async () => {
    const a = await setup("gestor-extras");
    const org = a.org.id;
    const where = { organizationId: org };
    await db.whatsappConversation.update({ where: { id: a.conv.id }, data: { clientId: null, caseId: null } });
    fakeAi({ ...OFFICE, cliente_novo: true });
    await run(a.ctx);
    expect(await db.lead.findMany({ where })).toHaveLength(1);
    expect((await db.whatsappConversation.findUniqueOrThrow({ where: { id: a.conv.id } })).leadId).not.toBeNull();

    const b = await setup("gestor-sumido");
    const inTen = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    fakeAi({ pendencia_de: "CLIENTE", resumo: "Ficou de vir assinar.", lembrete: { data: inTen, o_que_fazer: "conferir se compareceu" } });
    await db.whatsappMessage.create({ data: { organizationId: b.org.id, conversationId: b.conv.id, direction: "IN", status: "RECEIVED", type: "image" } });
    await run(b.ctx, new Date(Date.now() + 2 * 86_400_000));
    expect((await db.task.findMany({ where: { organizationId: b.org.id } })).map((t) => t.title.split(" – ")[1])).toEqual(["conferir se compareceu"]);
    expect((await dailyManagerReport(b.ctx))!.items[0]!.unsavedFiles).toBe(1);
    await run(b.ctx, new Date(Date.now() + 20 * 86_400_000));
    await run(b.ctx, new Date(Date.now() + 28 * 86_400_000));
    const chase = await db.task.findMany({ where: { organizationId: b.org.id, title: { contains: "cobrar o cliente" } } });
    expect(chase).toHaveLength(1);
    expect(await db.whatsappMessage.count({ where: { organizationId: b.org.id, direction: "OUT" } })).toBe(0);
  });

  it("não envia processo sigiloso à IA, respeita permissão e separa escritórios", async () => {
    const a = await setup("gestor-sigilo", true);
    fakeAi(OFFICE);
    await run(a.ctx);
    expect(seen).toHaveLength(0);
    expect(await db.task.count({ where: { organizationId: a.org.id } })).toBe(0);
    const lawyer = await addMember(a.org.id, "LAWYER");
    await expect(saveDailyManagerSettings(lawyer.ctx, {})).rejects.toThrow();
    const b = await makeOrgWithOwner("gestor-alheio");
    expect(await dailyManagerReport(b.ctx)).toBeNull();
  });

  it("uma rodada por vez e uma vez por dia no agendador; resposta fora do formato não cria tarefa", async () => {
    const a = await setup("gestor-agenda");
    fakeAi(OFFICE);
    const first = await startDailyRun(a.ctx);
    await expect(startDailyRun(a.ctx)).rejects.toThrow("em andamento");
    await first.work();
    const due = await startDueDailyRuns();
    await Promise.all(due.work.map((w) => w()));
    expect((await startDueDailyRuns()).started).toBe(0);
    __setAiProviderForTests({ name: "fake", model: "fake", complete: async () => ({ text: "não sei", inputTokens: 1, outputTokens: 1, model: "fake" }) });
    const b = await setup("gestor-ruim");
    await run(b.ctx);
    expect(await db.task.count({ where: { organizationId: b.org.id } })).toBe(0);
    expect((await dailyManagerReport(b.ctx))!.run.status).toBe("PARTIAL");
  });

  it("compromisso na agenda vira urgente, escala a tarefa já aberta e segura parecer e senha", async () => {
    const a = await setup("gestor-urgente");
    const where = { organizationId: a.org.id };
    fakeAi(OFFICE);
    await run(a.ctx);
    const boss = await addMember(a.org.id, "LAWYER");
    await saveDailyManagerSettings(a.ctx, { enabled: false, runAt: "00:00", fallbackAssigneeId: boss.ctx.userId, manual: "Manual.", guide: "", chaseAfterDays: 15 });
    await db.agendaEvent.create({ data: { ...where, title: "Perícia do INSS", startsAt: new Date(Date.now() + 2 * 86_400_000), caseId: a.kase.id, clientId: null } });
    await newMessage(a, "Posso remarcar? Minha senha do gov é Abc12345");
    fakeAi({ ...OFFICE, sugestao_resposta: "O INSS paga tudo, pode ficar tranquila." });
    await run(a.ctx);
    const task = await db.task.findFirstOrThrow({ where, include: { comments: true } });
    expect(await db.task.count({ where })).toBe(1);
    expect(task).toMatchObject({ priority: "HIGH", assigneeId: boss.ctx.userId });
    expect(task.comments.some((c) => c.body.startsWith("ATENÇÃO: Perícia do INSS"))).toBe(true);
    expect(seen.at(-1)).toContain("Perícia do INSS");
    expect(seen.at(-1)).not.toContain("Abc12345");
    const item = (await dailyManagerReport(a.ctx))!.items[0]!;
    expect(item).toMatchObject({ group: "urgent", deadline: { label: "Perícia do INSS" } });
    expect(item.suggestion).not.toContain("INSS paga");
  });

  it("Resolvido tira da lista, desfazer volta, e quem aguarda o cliente não some na rodada seguinte", async () => {
    const a = await setup("gestor-resolvido");
    const where = { organizationId: a.org.id };
    fakeAi({ ...OFFICE, pendencia_de: "CLIENTE" });
    await run(a.ctx);
    await run(a.ctx, new Date(Date.now() + 86_400_000));
    const item = (await dailyManagerReport(a.ctx))!.items[0]!;
    expect(item.group).toBe("waiting");
    await resolveDailyItem(a.ctx, item.id, true);
    expect((await dailyManagerReport(a.ctx))!.items).toHaveLength(0);
    await run(a.ctx, new Date(Date.now() + 10 * 86_400_000));
    expect(await db.task.count({ where })).toBe(0);
    await resolveDailyItem(a.ctx, item.id, false);
    expect((await dailyManagerReport(a.ctx))!.items).toHaveLength(1);
    const b = await makeOrgWithOwner("gestor-resolvido-alheio");
    await expect(resolveDailyItem(b.ctx, item.id, true)).rejects.toThrow();
  });

  it("rodada travada não fica em andamento; telefone de contato já cadastrado não vira oportunidade", async () => {
    const a = await setup("gestor-travada");
    const org = a.org.id;
    await db.clientContact.create({ data: { organizationId: org, clientId: (await db.client.findFirstOrThrow({ where: { organizationId: org } })).id, name: "Filha", phone: "(71) 9999-0000" } });
    await db.whatsappConversation.update({ where: { id: a.conv.id }, data: { clientId: null, caseId: null } });
    fakeAi({ ...OFFICE, cliente_novo: true });
    await run(a.ctx);
    expect(await db.lead.count({ where: { organizationId: org } })).toBe(0);
    expect((await dailyManagerReport(a.ctx))!.items[0]!.note).toContain("Maria Souza");
    await startDailyRun(a.ctx);
    await db.dailyManagerRun.updateMany({ where: { organizationId: org, status: "RUNNING" }, data: { heartbeatAt: new Date(Date.now() - 3_600_000) } });
    expect((await dailyManagerReport(a.ctx))!.run.status).toBe("FAILED");
  });
});
