import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { putObject } from "@/lib/storage/local-storage";
import { forwardToCowork } from "@/server/services/chat-tools.service";
import { ensureWorkspace } from "@/server/services/cowork-channel.service";
import { getMessage } from "@/server/services/cowork-message.service";
import { resolveCards, searchShareable } from "@/server/services/cowork-resource.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);

describe("Chat → Cowork: encaminhar conversa ou mensagem", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let ana: Awaited<ReturnType<typeof addMember>>; // advogada: vê o Chat
  let fin: Awaited<ReturnType<typeof addMember>>; // financeiro: está no Cowork, mas não vê o Chat
  let generalId: string;
  let bGeneralId: string;
  let convId: string;
  let textId: string;
  let photoId: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("fwdcw-a");
    B = await makeOrgWithOwner("fwdcw-b");
    ana = await addMember(A.org.id, "LAWYER", "fwdcw-ana");
    fin = await addMember(A.org.id, "FINANCE", "fwdcw-fin");
    for (const c of [A.ctx, ana.ctx, fin.ctx, B.ctx]) await ensureWorkspace(c);
    generalId = (await db.coworkChannel.findFirstOrThrow({ where: { organizationId: A.org.id, slug: "geral" } })).id;
    bGeneralId = (await db.coworkChannel.findFirstOrThrow({ where: { organizationId: B.org.id, slug: "geral" } })).id;
    const account = await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "Conta", tokenEnc: "TESTE", phoneNumberId: String(Date.now()) } });
    const conv = await db.whatsappConversation.create({ data: { organizationId: A.org.id, accountId: account.id, waId: "5511987654321", contactName: "Maria Encaminhada" } });
    convId = conv.id;
    textId = (await db.whatsappMessage.create({ data: { organizationId: A.org.id, conversationId: conv.id, direction: "IN", type: "text", body: "Bom dia, doutora\nRecebi a intimação", status: "RECEIVED" } })).id;
    const key = `${A.org.id}/${randomUUID()}`;
    await putObject(key, JPEG);
    photoId = (await db.whatsappMessage.create({ data: { organizationId: A.org.id, conversationId: conv.id, direction: "IN", type: "image", body: "foto do documento", mediaKey: key, mediaMime: "image/jpeg", mediaSize: JPEG.length, status: "RECEIVED" } })).id;
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("encaminha a conversa inteira como cartão, com o comentário", async () => {
    const r = await forwardToCowork(ana.ctx, { conversationId: convId, channelId: generalId, comment: "Alguém pode atender a Maria?" });
    const m = await getMessage(ana.ctx, r.messageId);
    expect(m.body).toBe("Alguém pode atender a Maria?");
    expect(m.cards).toEqual([expect.objectContaining({ kind: "CHAT", id: convId, accessible: true, title: "Maria Encaminhada", href: `/atendimento?c=${convId}` })]);
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, action: "whatsapp.forward_cowork", resourceId: convId } })).toBe(1);
  });

  it("sem comentário, o texto diz de quem é a conversa", async () => {
    const r = await forwardToCowork(ana.ctx, { conversationId: convId, channelId: generalId });
    expect((await getMessage(ana.ctx, r.messageId)).body).toBe("Conversa do WhatsApp com Maria Encaminhada");
  });

  it("encaminha uma mensagem de texto citada, com autor e data", async () => {
    const r = await forwardToCowork(ana.ctx, { conversationId: convId, messageId: textId, channelId: generalId, comment: "Veja isto" });
    const m = await getMessage(ana.ctx, r.messageId);
    expect(m.body).toMatch(/^Veja isto\n\nMensagem do WhatsApp — Maria Encaminhada, .+ às \d\d:\d\d:\n“Bom dia, doutora\nRecebi a intimação”$/);
    expect(r.attached).toBe(false);
  });

  it("encaminha uma foto com o arquivo anexado", async () => {
    const r = await forwardToCowork(ana.ctx, { conversationId: convId, messageId: photoId, channelId: generalId });
    expect(r.attached).toBe(true);
    const att = await db.coworkAttachment.findMany({ where: { messageId: r.messageId } });
    expect(att).toHaveLength(1);
    expect(att[0]).toMatchObject({ mimeType: "image/jpeg", sizeBytes: JPEG.length });
    expect((await getMessage(ana.ctx, r.messageId)).body).toContain("“foto do documento”");
  });

  it("quem não vê o Chat recebe o cartão como conteúdo restrito e não encaminha", async () => {
    const r = await forwardToCowork(ana.ctx, { conversationId: convId, channelId: generalId });
    const [card] = await resolveCards(fin.ctx, [{ kind: "CHAT", resourceId: convId }]);
    expect(card).toEqual({ kind: "CHAT", id: convId, accessible: false, label: "Conversa do WhatsApp" });
    expect((await getMessage(fin.ctx, r.messageId)).cards[0]).toMatchObject({ accessible: false });
    await expect(forwardToCowork(fin.ctx, { conversationId: convId, channelId: generalId })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await searchShareable(fin.ctx, "CHAT", "Maria")).toEqual([]);
  });

  it("busca a conversa para compartilhar pelo nome ou telefone", async () => {
    expect((await searchShareable(ana.ctx, "CHAT", "Encaminhada")).map((h) => h.id)).toContain(convId);
    expect((await searchShareable(ana.ctx, "CHAT", "987654321")).map((h) => h.id)).toContain(convId);
  });

  it("isola escritórios e recusa mensagem de outra conversa", async () => {
    await expect(forwardToCowork(B.ctx, { conversationId: convId, channelId: bGeneralId })).rejects.toBeInstanceOf(NotFoundError);
    await expect(forwardToCowork(ana.ctx, { conversationId: convId, channelId: bGeneralId })).rejects.toBeInstanceOf(NotFoundError);
    const other = await db.whatsappConversation.create({ data: { organizationId: A.org.id, accountId: (await db.whatsappConversation.findUniqueOrThrow({ where: { id: convId } })).accountId, waId: "5511900001111" } });
    await expect(forwardToCowork(ana.ctx, { conversationId: other.id, messageId: textId, channelId: generalId })).rejects.toBeInstanceOf(NotFoundError);
  });
});
