import { createHash } from "node:crypto";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { chatExportMedia, chatExportOriginal, deleteChatExport, generateChatAnnex, getChatExport, importChatExport, listChatExports, setMessageMarked, transcribeMarked } from "@/server/services/chat-export.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const TEXT = [
  "12/03/2024 14:00 - Chefe: bom dia",
  "12/03/2024 14:01 - Maria: bom dia",
  "12/03/2024 14:02 - Chefe: hoje fica até as 22h 😀",
  "12/03/2024 14:03 - Maria: PTT-1.opus (arquivo anexado)",
  "12/03/2024 14:04 - Chefe: sem marcar o ponto",
  "12/03/2024 14:05 - Maria: ok",
].join("\n");

async function zipFile() {
  const zip = new JSZip();
  zip.file("Conversa do WhatsApp com Chefe.txt", TEXT);
  zip.file("PTT-1.opus", Buffer.concat([Buffer.from("OggS"), Buffer.alloc(100)]));
  return zip.generateAsync({ type: "nodebuffer" });
}

async function setup(label: string) {
  const a = await makeOrgWithOwner(label);
  const client = await db.client.create({ data: { organizationId: a.org.id, type: "PERSON", status: "ACTIVE", name: "Maria Souza" } });
  return { ...a, client };
}

describe("Conversa exportada pelo cliente", () => {
  it("guarda o original intacto, mostra em ordem, busca, marca e gera o anexo em PDF", async () => {
    const a = await setup("conv-fluxo");
    const buffer = await zipFile();
    const row = await importChatExport(a.ctx, { clientId: a.client.id, fileName: "conversa.zip", buffer });
    expect(row.messageCount).toBe(6);
    expect(row.sha256).toBe(createHash("sha256").update(buffer).digest("hex"));
    expect((await chatExportOriginal(a.ctx, row.id)).data.equals(buffer)).toBe(true);
    await expect(importChatExport(a.ctx, { clientId: a.client.id, fileName: "conversa.zip", buffer })).rejects.toThrow(/já foi enviado/);

    expect((await getChatExport(a.ctx, row.id, { q: "ponto" })).messages.map((m) => m.seq)).toEqual([5]);
    const media = await chatExportMedia(a.ctx, row.id, 4);
    expect(media).toMatchObject({ mime: "audio/ogg", inline: true });

    await expect(generateChatAnnex(a.ctx, row.id)).rejects.toThrow(/Marque/);
    await setMessageMarked(a.ctx, row.id, 3, true);
    await setMessageMarked(a.ctx, row.id, 4, true);
    const view = await getChatExport(a.ctx, row.id, { onlyMarked: true });
    expect(view).toMatchObject({ marked: 2, pendingAudios: 1, total: 2 });

    const { documentId } = await generateChatAnnex(a.ctx, row.id);
    const doc = await db.document.findUniqueOrThrow({ where: { id: documentId } });
    expect(doc).toMatchObject({ clientId: a.client.id, mimeType: "application/pdf", organizationId: a.org.id });

    // IA desligada por padrão: nada vai para fora
    await expect(transcribeMarked(a.ctx, row.id)).rejects.toThrow(/desligada/);

    await deleteChatExport(a.ctx, row.id);
    expect(await listChatExports(a.ctx, a.client.id)).toEqual([]);
    expect(await db.chatExportMessage.count({ where: { exportId: row.id } })).toBe(0);
  });

  it("recusa arquivo que não é conversa", async () => {
    const a = await setup("conv-ruim");
    await expect(importChatExport(a.ctx, { clientId: a.client.id, fileName: "x.txt", buffer: Buffer.from("qualquer coisa") })).rejects.toThrow(/Não reconheci/);
    await expect(importChatExport(a.ctx, { clientId: a.client.id, fileName: "x.zip", buffer: Buffer.from("PK\u0003\u0004quebrado") })).rejects.toThrow(/ZIP/);
  });

  it("permissão e separação entre escritórios", async () => {
    const a = await setup("conv-a");
    const b = await setup("conv-b");
    const row = await importChatExport(a.ctx, { clientId: a.client.id, fileName: "c.txt", buffer: Buffer.from(TEXT) });
    await expect(getChatExport(b.ctx, row.id)).rejects.toThrow(/não encontrada/);
    await expect(chatExportMedia(b.ctx, row.id, 1)).rejects.toThrow(/não encontrada/);
    await expect(chatExportOriginal(b.ctx, row.id)).rejects.toThrow(/não encontrada/);
    await expect(setMessageMarked(b.ctx, row.id, 1, true)).rejects.toThrow(/não encontrada/);
    await expect(deleteChatExport(b.ctx, row.id)).rejects.toThrow(/não encontrada/);
    await expect(importChatExport(b.ctx, { clientId: a.client.id, fileName: "c.txt", buffer: Buffer.from(TEXT) })).rejects.toThrow(/não encontrado/);

    const noWrite = { ...a.ctx, permissions: new Set(["clients:read", "documents:read"]) };
    expect((await getChatExport(noWrite, row.id)).total).toBe(6);
    await expect(setMessageMarked(noWrite, row.id, 1, true)).rejects.toThrow();
    await expect(generateChatAnnex(noWrite, row.id)).rejects.toThrow();
    await expect(getChatExport({ ...a.ctx, permissions: new Set(["clients:read"]) }, row.id)).rejects.toThrow();
  });

  it("conversa ligada a processo sigiloso só aparece para quem vê o processo", async () => {
    const a = await setup("conv-sigilo");
    const lawyer = (await addMember(a.org.id, "LAWYER")).ctx;
    const kase = await db.case.create({ data: { organizationId: a.org.id, title: "Sigiloso", confidential: true, status: "ACTIVE" } });
    await db.caseParty.create({ data: { organizationId: a.org.id, caseId: kase.id, clientId: a.client.id, role: "PLAINTIFF", name: "Maria", isOurClient: true } });
    const row = await importChatExport(a.ctx, { clientId: a.client.id, caseId: kase.id, fileName: "c.txt", buffer: Buffer.from(TEXT) });
    expect(await listChatExports(lawyer, a.client.id)).toEqual([]);
    await expect(getChatExport(lawyer, row.id)).rejects.toThrow(/não encontrada/);
    await expect(chatExportOriginal(lawyer, row.id)).rejects.toThrow(/não encontrada/);
    await expect(importChatExport(lawyer, { clientId: a.client.id, caseId: kase.id, fileName: "d.txt", buffer: Buffer.from(TEXT + "\n13/03/2024 10:00 - Maria: x") })).rejects.toThrow(/não encontrado/);
    await db.caseMember.create({ data: { organizationId: a.org.id, caseId: kase.id, userId: lawyer.userId } });
    expect((await getChatExport(lawyer, row.id)).total).toBe(6);
  });
});
