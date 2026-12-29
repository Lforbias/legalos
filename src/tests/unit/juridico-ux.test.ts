import { describe, expect, it } from "vitest";
import { departmentItems, departmentOfPath, EVOLUTION_NAV, navAlias } from "@/config/evolution-navigation";
import { courtLinkState } from "@/modules/cases/court-link";
import { taskOverdueText } from "@/modules/deadlines/tone";

describe("vínculo com o tribunal", () => {
  const base = { number: "0000001-02.2026.8.26.0100", monitoring: true };
  it("só diz vinculado quando há fonte viva", () => {
    expect(courtLinkState({ ...base, covered: true })).toBe("linked");
    expect(courtLinkState({ ...base, covered: false })).toBe("uncovered");
    expect(courtLinkState({ ...base, covered: null })).toBeNull();
    expect(courtLinkState({ ...base, monitoring: false, covered: null })).toBe("unlinked");
    expect(courtLinkState({ ...base, number: null, covered: true })).toBeNull();
  });
});

describe("tarefa atrasada no processo", () => {
  it("mostra data e há quantos dias", () => {
    expect(taskOverdueText("2026-12-24", "America/Sao_Paulo", "2026-12-27")).toBe("24/12 · atrasada há 3 dias");
    expect(taskOverdueText("2026-12-26", "America/Sao_Paulo", "2026-12-27")).toBe("26/12 · atrasada há 1 dia");
    expect(taskOverdueText("2026-12-27", "America/Sao_Paulo", "2026-12-27")).toBeNull();
  });
});

describe("menu enxuto", () => {
  it("Jurídico tem só o essencial; Agenda e Clientes ficam no alto", () => {
    expect(departmentItems("juridico").map((i) => i.label)).toEqual(["Processos", "Prazos", "Intimações", "Documentos", "Cálculos"]);
    expect(EVOLUTION_NAV.filter((i) => i.top).map((i) => i.href)).toEqual(["/agenda", "/clientes", "/meu-financeiro"]);
    expect(departmentItems("atendimento").map((i) => i.href)).not.toContain("/clientes");
    expect(departmentItems("administracao").map((i) => i.label)).toContain("Fontes e conexões");
  });
  it("telas que viraram aba marcam o item certo", () => {
    expect(navAlias("/assinaturas")).toBe("/documentos");
    expect(navAlias("/caixa-de-entrada/arquivo")).toBe("/escritorio/juridico/publicacoes");
    expect(navAlias("/tarefas/abc")).toBe("/agenda");
    expect(departmentOfPath("/escritorio/juridico/fontes")).toBe("administracao");
    expect(departmentOfPath("/clientes/abc")).toBe("lobby");
    expect(departmentOfPath("/escritorio")).toBe("lobby");
    expect(departmentOfPath("/nada")).toBeNull();
  });
});
