import { describe, expect, it } from "vitest";
import { cleanSenderName, isTeamSignature, leadingBoldLine } from "@/lib/whatsapp/sender-name";

describe("assinatura com o nome no WhatsApp", () => {
  it("limpa asteriscos e quebras do nome", () => {
    expect(cleanSenderName(" Ana *Lima*\n ")).toBe("Ana Lima");
    expect(cleanSenderName(null)).toBe("");
  });
  it("reconhece só uma linha em negrito no começo", () => {
    expect(leadingBoldLine("*Ana Lima*\nOi")).toBe("Ana Lima");
    expect(leadingBoldLine("*Ana:*\nOi")).toBe("Ana:");
    expect(leadingBoldLine("*Atenção* leia isto")).toBeNull();
  });
  it("só conta como assinatura se for nome da equipe", () => {
    expect(isTeamSignature("ana:", ["Ana Lima"])).toBe(true);
    expect(isTeamSignature("Ana Lima", ["Ana Lima"])).toBe(true);
    expect(isTeamSignature("Documentos necessários", ["Ana Lima"])).toBe(false);
  });
});
