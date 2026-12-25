import { describe, expect, it } from "vitest";
import { canResend, currentText, draftKey, drafts, loadDraft, saveDraft } from "@/modules/whatsapp/message-view";

const failed = { direction: "OUT", status: "FAILED", type: "text", automatic: false, historical: false, deletedAt: null };

describe("tela do WhatsApp: itens aprovados", () => {
  it("mostra o texto editado no lugar do original", () => {
    expect(currentText({ body: "R$ 100", editedBody: "R$ 1.000" })).toBe("R$ 1.000");
    expect(currentText({ body: "oi", editedBody: null })).toBe("oi");
  });

  it("só oferece reenvio para o que o servidor aceita", () => {
    expect(canResend(failed)).toBe(true);
    for (const change of [{ direction: "IN" }, { status: "SENT" }, { type: "template" }, { type: "interactive" }, { automatic: true }, { historical: true }, { deletedAt: "2026-12-24T00:00:00Z" }])
      expect(canResend({ ...failed, ...change })).toBe(false);
  });

  it("guarda o rascunho por usuário e conversa, sem transformar nota em mensagem", () => {
    drafts.clear();
    const a = draftKey("u1", "c1");
    saveDraft(a, { text: "anotação", note: true }, false);
    expect(loadDraft(a, false)).toEqual({ text: "anotação", note: true });
    expect(loadDraft(draftKey("u2", "c1"), false).text).toBe("");
    // Na ficha não há opção de nota: não carrega e não apaga o que foi guardado.
    expect(loadDraft(a, true)).toEqual({ text: "", note: false });
    saveDraft(a, { text: "", note: false }, true);
    expect(loadDraft(a, false).text).toBe("anotação");
    saveDraft(a, { text: "", note: true }, false);
    expect(drafts.has(a)).toBe(false);
  });
});
