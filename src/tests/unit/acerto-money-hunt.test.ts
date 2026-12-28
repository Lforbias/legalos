import { describe, expect, it } from "vitest";
import { findMilestone } from "@/lib/finance/money-hunt";
import { percentOfCents, settlementMessage, settlementNet } from "@/lib/finance/acerto";

const one = (text: string, side: "PLAINTIFF" | "DEFENDANT" | null = "PLAINTIFF") => findMilestone([{ text, at: new Date("2026-05-10") }], side)?.kind ?? null;

describe("conta do acerto", () => {
  it("percentual em centavos, arredondando no meio", () => {
    expect(percentOfCents(3_840_000n, "30")).toBe(1_152_000n);
    expect(percentOfCents(5n, "30")).toBe(2n);
    expect(percentOfCents(100_001n, "33.3333")).toBe(33_334n);
    expect(settlementNet(3_840_000n, 1_152_000n, [20_000n, 1n])).toEqual({ expenses: 20_001n, net: 2_667_999n });
  });
  it("mensagem traz a conta e nenhum dado de pagamento", () => {
    const m = settlementMessage({ clientName: "Maria Souza", officeName: "Escritório X", gross: "38400.00", fee: "11520.00", expenses: [{ description: "custas", amount: "200.00" }], net: "26680.00" });
    expect(m).toContain("R$ 26.680,00");
    expect(m).not.toMatch(/pix|chave|http|agência/i);
  });
});

describe("marcos de dinheiro nos andamentos", () => {
  it("reconhece alvará, acordo e trânsito", () => {
    expect(one("Expedido alvará de levantamento")).toBe("alvara");
    expect(one("Homologado o acordo")).toBe("acordo");
    expect(one("Homologo, por sentença, o acordo celebrado entre as partes")).toBe("acordo");
    expect(one("Transitado em julgado")).toBe("transito");
  });
  it("não conta pedido, negativa, condição nem alvará de soltura", () => {
    expect(one("Petição: requer a expedição de alvará de levantamento")).toBeNull();
    expect(one("Após o trânsito em julgado, expeça-se alvará de levantamento")).toBeNull();
    expect(one("Deixo de homologar o acordo")).toBeNull();
    expect(one("Expedido alvará de soltura")).toBeNull();
    expect(one("Levantamento da suspensão do processo")).toBeNull();
    expect(one("Aguarde-se o trânsito em julgado")).toBeNull();
  });
  it("trânsito de sentença contrária ao nosso lado não é dinheiro", () => {
    const s = [{ text: "Julgado improcedente o pedido", at: new Date("2026-01-01") }, { text: "Transitado em julgado", at: new Date("2026-02-01") }];
    expect(findMilestone(s, "PLAINTIFF")).toBeNull();
    expect(findMilestone(s, "DEFENDANT")?.kind).toBe("transito");
  });
});
