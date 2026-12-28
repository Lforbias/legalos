import { describe, expect, it } from "vitest";
import { describeAudit } from "@/lib/audit-labels";

describe("nomes da auditoria", () => {
  it("usa a frase própria e, sem ela, verbo e assunto em português", () => {
    expect(describeAudit("document.upload")).toBe("Enviou um documento");
    expect(describeAudit("snippet.create")).toBe("Criou · Documentos, modelos e exportações");
    expect(describeAudit("zzz.coisa")).toBe("Ação registrada · Outros");
  });
});
