import { describe, expect, it } from "vitest";
import { departmentItems, departmentOfPath, EVOLUTION_NAV } from "@/config/evolution-navigation";
import { cashLeft, isOverdue } from "@/lib/finance/money";
import { findUnknownVariables } from "@/lib/templates/merge";
import { DOCUMENT_CATEGORIES } from "@/modules/documents/schemas";
import { TEMPLATE_STARTERS, templateSchema } from "@/modules/templates/schemas";

describe("financeiro: vencido, caixa, menu e modelos prontos", () => {
  it("só está vencido o que segue em aberto e passou da data", () => {
    expect(isOverdue("OPEN", "2026-12-14", "2026-12-27")).toBe(true);
    expect(isOverdue("PARTIAL", "2026-12-26", "2026-12-27")).toBe(true);
    expect(isOverdue("OPEN", "2026-12-27", "2026-12-27")).toBe(false);
    expect(isOverdue("PAID", "2026-12-14", "2026-12-27")).toBe(false);
    expect(isOverdue("CANCELED", "2026-12-14", "2026-12-27")).toBe(false);
  });

  it("sobrou no caixa é recebido menos pago, em centavos, e pode ser negativo", () => {
    expect(cashLeft("0.30", "0.10")).toBe("0.20");
    expect(cashLeft("1000.00", "1240.50")).toBe("-240.50");
    expect(cashLeft("0.00", "0.00")).toBe("0.00");
  });

  it("o menu Lançamentos abre a lista e há uma só visão geral do financeiro", () => {
    expect(departmentItems("financeiro").find((i) => i.label === "Lançamentos")?.href).toBe("/financeiro/lancamentos");
    expect(departmentItems("financeiro").find((i) => i.label === "Fluxo de caixa")?.href).toBe("/financeiro/fluxo-de-caixa");
    expect(EVOLUTION_NAV.find((i) => i.key === "evo-financeiro")?.href).toBe("/financeiro");
    expect(departmentOfPath("/financeiro")).toBe("financeiro");
    expect(departmentOfPath("/financeiro/faturas")).toBe("financeiro");
    expect(departmentOfPath("/financeiro/fluxo-de-caixa")).toBe("financeiro");
  });

  it("os modelos prontos passam na validação e só usam campos conhecidos", () => {
    for (const t of Object.values(TEMPLATE_STARTERS)) {
      expect(templateSchema.safeParse(t).success).toBe(true);
      expect(findUnknownVariables(t.body)).toEqual([]);
      expect(DOCUMENT_CATEGORIES as readonly string[]).toContain(t.category);
    }
  });
});
