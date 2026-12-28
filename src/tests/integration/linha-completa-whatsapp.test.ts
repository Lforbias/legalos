import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { createCase } from "@/server/services/case.service";
import { consolidatedHistory } from "@/server/services/case-extras.service";
import { clientTimeline } from "@/server/services/client-timeline.service";
import { markWhatsappCases } from "@/server/services/history-whatsapp.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const base = { number: "", legacyNumber: "", title: "Caso", area: "", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };

describe("linha completa — WhatsApp, ligações e marcação à mão", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let two: string;
  let one: string;
  let first: string;
  let second: string;
  let only: string;
  let chat: string;
  let chatOne: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("lc-a");
    B = await makeOrgWithOwner("lc-b");
    lawyer = await addMember(A.org.id, "LAWYER", "lc-adv");
    const client = async (name: string) => (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name } })).id;
    two = await client("Cliente com dois");
    one = await client("Cliente com um");
    first = (await createCase(A.ctx, { ...base, title: "Primeiro", clientId: two })).id;
    second = (await createCase(A.ctx, { ...base, title: "Segundo", clientId: two })).id;
    only = (await createCase(A.ctx, { ...base, title: "Único", clientId: one })).id;
    const account = await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "t", phoneNumberId: "9911", tokenEnc: "TESTE" } });
    const conversation = async (clientId: string, waId: string) => (await db.whatsappConversation.create({ data: { organizationId: A.org.id, accountId: account.id, waId, clientId, contactName: "Contato" } })).id;
    chat = await conversation(two, "5511900000001");
    chatOne = await conversation(one, "5511900000002");
    const msg = (conversationId: string, at: string, type = "text", direction = "IN") => db.whatsappMessage.create({ data: { organizationId: A.org.id, conversationId, direction, type, status: "RECEIVED", body: type === "call" ? "Ligação não atendida." : "oi", createdAt: new Date(at) } });
    // 01:00 UTC ainda é o dia anterior em São Paulo
    await msg(chat, "2026-03-10T15:00:00Z");
    await msg(chat, "2026-03-11T01:00:00Z", "audio", "OUT");
    await msg(chat, "2026-03-12T15:00:00Z");
    await msg(chat, "2026-03-12T16:00:00Z", "call", "NOTE");
    await msg(chat, "2026-03-12T17:00:00Z", "text", "NOTE");
    await msg(chatOne, "2026-03-10T15:00:00Z");
  });

  // o banco de testes é compartilhado: a conta tem senha falsa e não pode sobrar para os testes do WhatsApp
  afterAll(async () => {
    await db.whatsappAccount.deleteMany({ where: { organizationId: A.org.id } });
  });

  const talk = async (caseId: string) => (await consolidatedHistory(A.ctx, caseId, 200, { complete: true })).filter((i) => i.source === "WhatsApp" || i.source === "Ligação");

  it("um processo só: entra sozinho; dois: fica só no cliente", async () => {
    expect((await talk(only)).map((i) => i.title)).toEqual(["1 mensagem"]);
    expect(await talk(first)).toEqual([]);
    expect(await talk(second)).toEqual([]);
    const t = await clientTimeline(A.ctx, two);
    const wa = t.items.filter((i) => i.origin === "cliente");
    expect(wa.map((i) => i.title)).toEqual(["Ligação não atendida.", "1 mensagem", "2 mensagens, 1 áudio"]);
    expect(t.pending).toBe(3);
    expect((await clientTimeline(A.ctx, one)).pending).toBe(0);
    // a aba do histórico não muda
    expect((await consolidatedHistory(A.ctx, only)).some((i) => i.source === "WhatsApp")).toBe(false);
  });

  it("marcar leva para o processo escolhido, troca e desfaz", async () => {
    const mark = (refKey: string, caseIds: string[]) => markWhatsappCases(A.ctx, { conversationId: chat, refKey, caseIds });
    await mark("day:2026-03-10", [first]);
    expect((await talk(first)).map((i) => i.title)).toEqual(["2 mensagens, 1 áudio"]);
    expect(await talk(second)).toEqual([]);
    expect((await clientTimeline(A.ctx, two)).pending).toBe(2);
    await mark("day:2026-03-10", [second]);
    expect(await talk(first)).toEqual([]);
    expect(await talk(second)).toHaveLength(1);
    await mark("day:2026-03-10", []);
    expect(await talk(second)).toEqual([]);
    expect((await clientTimeline(A.ctx, two)).pending).toBe(3);
  });

  it("recusa processo de outro cliente, outro escritório e quem não pode", async () => {
    const input = { conversationId: chat, refKey: "day:2026-03-10", caseIds: [first] };
    await expect(markWhatsappCases(A.ctx, { ...input, caseIds: [only] })).rejects.toBeInstanceOf(ValidationError);
    await expect(markWhatsappCases(B.ctx, input)).rejects.toBeInstanceOf(NotFoundError);
    await expect(clientTimeline(B.ctx, two)).rejects.toBeInstanceOf(NotFoundError);
    const reader = { ...A.ctx, permissions: new Set([...A.ctx.permissions].filter((p) => p !== "whatsapp:write")) };
    await expect(markWhatsappCases(reader as typeof A.ctx, input)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("conversa ligada a processo sigiloso some para quem não é da equipe", async () => {
    const secret = (await createCase(A.ctx, { ...base, title: "Sigiloso", confidential: true, clientId: two })).id;
    await db.whatsappConversationCase.create({ data: { organizationId: A.org.id, conversationId: chat, caseId: secret } });
    const t = await clientTimeline(lawyer.ctx, two);
    expect(t.items.some((i) => i.source === "WhatsApp" || i.source === "Ligação")).toBe(false);
    expect(t.items.some((i) => i.caseTitle === "Sigiloso")).toBe(false);
    await expect(markWhatsappCases(lawyer.ctx, { conversationId: chat, refKey: "day:2026-03-10", caseIds: [first] })).rejects.toBeInstanceOf(NotFoundError);
  });
});
