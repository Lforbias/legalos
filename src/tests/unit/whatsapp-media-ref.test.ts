/** O `ref` do arquivo é a mensagem em protobuf, com a biblioteca de verdade: as chaves precisam sobreviver à ida e volta. */
import { describe, expect, it } from "vitest";
import { proto } from "baileys";

describe("ref de arquivo do WhatsApp", () => {
  it("preserva as chaves de download", () => {
    const message = { key: { id: "A", remoteJid: "5571999998888@s.whatsapp.net", fromMe: false }, messageTimestamp: 1_790_000_000, message: { documentMessage: { url: "https://mmg.whatsapp.net/x", directPath: "/x", mediaKey: Buffer.alloc(32, 7), fileEncSha256: Buffer.alloc(32, 9), fileName: "rg.pdf", mimetype: "application/pdf" } } };
    const ref = Buffer.from(proto.WebMessageInfo.encode(proto.WebMessageInfo.fromObject(message) as never).finish()).toString("base64");
    const back = proto.WebMessageInfo.decode(Buffer.from(ref, "base64"));
    expect(back.key!.id).toBe("A");
    expect(back.message!.documentMessage!.directPath).toBe("/x");
    expect(Buffer.from(back.message!.documentMessage!.mediaKey!)).toEqual(Buffer.alloc(32, 7));
  });
});
