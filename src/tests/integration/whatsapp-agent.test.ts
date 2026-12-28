import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const sent: { to: string; body: string }[] = [];
vi.mock("@/server/services/whatsapp-transport", () => ({
  getTransport: async () => ({ provider: "QR", accountId: "acc", sendText: async (to: string, body: string) => { sent.push({ to, body }); return `qr:agent:${sent.length}`; }, sendFile: async () => "x" }),
}));

// A transcrição é simulada: o teste não pode chamar o provedor de verdade.
vi.mock("@/server/services/service-session.service", async (original) => ({ ...(await original<object>()), transcribeAudio: async () => ({ text: "" }) }));

import { db } from "@/lib/db/client";
import { __setToolChatForTests } from "@/lib/ai/tool-chat";
import { setOrgAiEnabled } from "@/server/services/ai.service";
import { saveWhatsappNoticePrefs } from "@/server/services/notice-whatsapp.service";
import { isAgentEcho, processAgentMessage, routeToAgent, setWhatsappAgentForMe, setWhatsappAgentForOffice } from "@/server/services/whatsapp-agent.service";
import { makeOrgWithOwner } from "./helpers";

const PHONE = "5511912345678";
let seq = 0;
const inbound = (text: string, waId = PHONE) => ({ waMessageId: `in:${++seq}`, waId, type: "text", text, fromMe: false, media: null });

async function say(A: { org: { id: string } }, text: string) {
  const m = inbound(text);
  const routed = await routeToAgent({ id: "00000000-0000-4000-8000-000000000001", organizationId: A.org.id }, m);
  const row = await db.whatsappAgentMessage.findUnique({ where: { waMessageId: m.waMessageId } });
  if (row) {
    await processAgentMessage(row.id); // o setImmediate também tenta; o claim garante uma resposta só
    for (let i = 0; i < 100; i++) {
      const cur = await db.whatsappAgentMessage.findUniqueOrThrow({ where: { id: row.id }, select: { status: true } });
      if (cur.status === "DONE" || cur.status === "FAILED") break;
      await new Promise((r) => setTimeout(r, 30));
    }
  }
  return { routed, last: sent.at(-1)?.body ?? "" };
}

describe("assistente do LegalOS no WhatsApp (IA e WhatsApp simulados)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  beforeAll(async () => {
    A = await makeOrgWithOwner("wagent");
    await setOrgAiEnabled(A.ctx, true);
    await saveWhatsappNoticePrefs(A.ctx, { phone: "(11) 91234-5678", enabled: false });
  });
  afterEach(() => __setToolChatForTests(undefined));

  it("desligado no escritório ou sem opt-in: a mensagem segue para o Chat", async () => {
    expect((await say(A, "oi")).routed).toBe(false);
    await setWhatsappAgentForOffice(A.ctx, true);
    expect((await say(A, "oi")).routed).toBe(false); // a pessoa ainda não ligou
    await setWhatsappAgentForMe(A.ctx, true);
    expect((await say(A, "ajuda")).last).toMatch(/Assistente do LegalOS/);
  });

  it("áudio é guardado (a chave precisa ser aceita pelo armazenamento)", async () => {
    const m = { ...inbound(""), type: "audio", text: null, media: { mime: "audio/ogg", fetch: async () => ({ buffer: Buffer.from("ogg"), mime: "audio/ogg" }) } };
    expect(await routeToAgent({ id: "00000000-0000-4000-8000-000000000001", organizationId: A.org.id }, m)).toBe(true);
    expect((await db.whatsappAgentMessage.findUniqueOrThrow({ where: { waMessageId: m.waMessageId } })).kind).toBe("audio");
    // espera o processamento em segundo plano, senão a resposta do áudio cai no meio do teste seguinte
    await vi.waitFor(async () => expect(["DONE", "FAILED"]).toContain((await db.whatsappAgentMessage.findUniqueOrThrow({ where: { waMessageId: m.waMessageId } })).status), { timeout: 5000 });
  });

  it("outro número nunca fala com o assistente", async () => {
    expect(await routeToAgent({ id: "00000000-0000-4000-8000-000000000001", organizationId: A.org.id }, inbound("quais prazos?", "5521988887777"))).toBe(false);
  });

  it("consulta com as ferramentas, só leitura e propostas; histórico fica na conversa do assistente", async () => {
    __setToolChatForTests({ name: "test", model: "test", async run(i) {
      expect(i.tools.some((t) => t.name === "listar_prazos")).toBe(true);
      expect(i.tools.some((t) => t.name === "criar_tarefa")).toBe(false); // nada grava direto
      const r = await i.runTool("listar_equipe", {});
      expect(r).toMatch(/.+/);
      return { text: "Você não tem prazos esta semana.", inputTokens: 5, outputTokens: 5, model: "test", toolCalls: 1 };
    } });
    const r = await say(A, "quais prazos vencem esta semana?");
    expect(r.last).toBe("Você não tem prazos esta semana.");
    expect(await isAgentEcho(`qr:agent:${sent.length}`)).toBe(true);
    const conv = await db.assistantConversation.findFirstOrThrow({ where: { organizationId: A.org.id, channel: "whatsapp" } });
    expect(await db.assistantMessage.count({ where: { conversationId: conv.id } })).toBe(2);
  });

  it("pedido de alteração vira proposta com código; SIM grava, NÃO cancela", async () => {
    __setToolChatForTests({ name: "test", model: "test", async run(i) {
      await i.runTool("propor_tarefa", { title: "Conferir cálculos do caso Maria" });
      return { text: "Preparei a tarefa.", inputTokens: 5, outputTokens: 5, model: "test", toolCalls: 1 };
    } });
    const r = await say(A, "cria uma tarefa: conferir cálculos do caso Maria");
    const code = /SIM ([A-Z0-9]{4})/.exec(r.last)?.[1];
    expect(code).toBeTruthy();
    expect(await db.task.count({ where: { organizationId: A.org.id, title: "Conferir cálculos do caso Maria" } })).toBe(0);
    expect((await say(A, `sim ${code!.toLowerCase()}`)).last).toMatch(/Feito/);
    expect(await db.task.count({ where: { organizationId: A.org.id, title: "Conferir cálculos do caso Maria" } })).toBe(1);
    expect((await say(A, `sim ${code}`)).last).toMatch(/Não achei nada pendente/);

    __setToolChatForTests({ name: "test", model: "test", async run(i) {
      await i.runTool("propor_tarefa", { title: "Tarefa que não quero" });
      return { text: "Preparei.", inputTokens: 1, outputTokens: 1, model: "test", toolCalls: 1 };
    } });
    const code2 = /SIM ([A-Z0-9]{4})/.exec((await say(A, "cria outra tarefa")).last)![1]!;
    expect((await say(A, `não ${code2}`)).last).toMatch(/cancelei/);
    expect(await db.task.count({ where: { organizationId: A.org.id, title: "Tarefa que não quero" } })).toBe(0);
  });

  it("cada mensagem é respondida uma vez só", async () => {
    __setToolChatForTests({ name: "test", model: "test", async run() { return { text: "uma vez", inputTokens: 1, outputTokens: 1, model: "test", toolCalls: 0 }; } });
    const m = inbound("teste");
    const before = sent.length; // a fila já começa a responder durante a entrada
    await routeToAgent({ id: "00000000-0000-4000-8000-000000000001", organizationId: A.org.id }, m);
    await routeToAgent({ id: "00000000-0000-4000-8000-000000000001", organizationId: A.org.id }, m);
    const row = await db.whatsappAgentMessage.findUniqueOrThrow({ where: { waMessageId: m.waMessageId } });
    await Promise.all([processAgentMessage(row.id), processAgentMessage(row.id)]);
    for (let i = 0; i < 200; i++) {
      if ((await db.whatsappAgentMessage.findUniqueOrThrow({ where: { id: row.id }, select: { status: true } })).status === "DONE") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(sent.slice(before).filter((s) => s.body === "uma vez")).toHaveLength(1);
    expect(await db.whatsappAgentMessage.count({ where: { waMessageId: m.waMessageId } })).toBe(1);
  });
});
