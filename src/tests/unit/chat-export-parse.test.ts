import { describe, expect, it } from "vitest";
import { mediaKind, parseChatText } from "@/lib/chat-export/parse";

describe("leitura do Exportar conversa", () => {
  it("Android em português: anexos, várias linhas e avisos do aplicativo", () => {
    const m = parseChatText([
      "12/03/2024 09:00 - As mensagens são protegidas com criptografia",
      "12/03/2024 14:05 - Chefe: Hoje você fica até as 22h",
      "sem marcar no ponto: entendeu?",
      "12/03/2024 14:06 - Maria Souza: PTT-20240312-WA0001.opus (arquivo anexado)",
      "13/03/2024, 08:00 - +55 11 99999-0000: <Mídia oculta>",
    ].join("\n"));
    expect(m).toHaveLength(4);
    expect(m[0]).toMatchObject({ author: null, sentAt: "2024-03-12 09:00:00" });
    expect(m[1]).toMatchObject({ author: "Chefe", body: "Hoje você fica até as 22h\nsem marcar no ponto: entendeu?" });
    expect(m[2]).toMatchObject({ author: "Maria Souza", mediaName: "PTT-20240312-WA0001.opus", body: "" });
    expect(m[3]).toMatchObject({ author: "+55 11 99999-0000", mediaName: null, body: "<Mídia oculta>" });
  });

  it("iPhone: colchetes, marcas invisíveis, ano curto e legenda no anexo", () => {
    const m = parseChatText("[05/04/24, 18:30:12] Chefe: \u200e<anexado: 00000012-PHOTO.jpg>\r\n\u200e[05/04/24, 18:31:00] Maria: ok");
    expect(m[0]).toMatchObject({ sentAt: "2024-04-05 18:30:12", author: "Chefe", mediaName: "00000012-PHOTO.jpg", body: "" });
    expect(m[1]).toMatchObject({ author: "Maria", body: "ok" });
  });

  it("só inverte dia e mês quando o arquivo prova (inglês, AM/PM)", () => {
    const m = parseChatText("3/25/24, 9:05 PM - Boss: stay\n4/2/24, 12:10 AM - Ana: ok");
    expect(m.map((x) => x.sentAt)).toEqual(["2024-03-25 21:05:00", "2024-04-02 00:10:00"]);
    expect(parseChatText("03/04/2024 10:00 - A: x")[0]!.sentAt).toBe("2024-04-03 10:00:00");
  });

  it("texto que não é conversa não vira mensagem", () => {
    expect(parseChatText("nome;telefone\nAna;119")).toEqual([]);
    expect(mediaKind("a.OPUS")).toBe("audio");
  });
});
