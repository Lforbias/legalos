import { describe, expect, it } from "vitest";
import { explainMovement } from "@/lib/judicial/movement-explain";

describe("andamento traduzido", () => {
  it.each([
    ["Juntada de Petição de Manifestação (Outras)", /petição ou documento/, "atencao"],
    ["Conclusos para decisão", /juiz decidir/, "info"],
    ["Julgado procedente o pedido", /sentença/, "acao"],
    ["Transitado em Julgado em 10/11/2026", /definitiva/, "acao"],
    ["Audiência de instrução designada para 12/02/2027", /audiência/, "acao"],
    ["Expedição de intimação eletrônica", /intimação/, "acao"],
    ["Decorrido prazo de EMPRESA LTDA em 01/12/2026", /Terminou o prazo/, "atencao"],
    ["Expedido alvará de levantamento", /Dinheiro liberado/, "acao"],
    ["Arquivado Definitivamente", /arquivado/, "atencao"],
    ["Remetidos os Autos para o TRT", /enviado/, "info"],
  ])("%s", (title, re, level) => {
    const e = explainMovement(title);
    expect(e?.plain).toMatch(re);
    expect(e?.level).toBe(level);
  });
  it("não inventa quando não reconhece", () => {
    expect(explainMovement("Evento 77 — ATO ORDINATÓRIO XPTO")).toBeNull();
  });
});
describe("conclusão para sentença não é sentença", () => {
  it("Conclusos para sentença", () => expect(explainMovement("Conclusos para sentença")?.level).toBe("info"));
});
