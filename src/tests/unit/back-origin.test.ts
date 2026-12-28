import { describe, expect, it } from "vitest";
import { EMPTY_MEMORY, originLabel, rememberUrl, type NavMemory } from "@/lib/navigation/back-origin";

const A = "3f2b8a10-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const walk = (...urls: string[]) => urls.reduce<NavMemory>(rememberUrl, EMPTY_MEMORY);

describe("voltar para a tela de origem", () => {
  it("guarda a lista com os filtros e não troca a origem ao editar, mudar de aba ou voltar", () => {
    const m = walk("/clientes?q=a&tipo=PERSON", `/clientes/${A}`, `/clientes/${A}?aba=contatos`, `/clientes/${A}/editar`, `/clientes/${A}`, `/processos/${A}`, `/clientes/${A}`);
    expect(m.origins[`/clientes/${A}`]).toBe("/clientes?q=a&tipo=PERSON");
    expect(m.origins[`/processos/${A}`]).toBe(`/clientes/${A}`);
  });

  it("lembra a última tela fora das pastas dos clientes", () => {
    expect(walk(`/clientes/${A}`, `/area-de-trabalho/${A}`, "/area-de-trabalho").lastApp).toBe(`/clientes/${A}`);
  });

  it("dá nome à origem e ignora telas que não fazem sentido", () => {
    expect(originLabel("/alertas")).toBe("Central de alertas");
    expect(originLabel(`/atendimento?f=all&c=${A}`)).toBe("Conversa");
    expect(originLabel(`/processos/${A}`)).toBe("Processo");
    expect(originLabel("/tarefas/nova")).toBeNull();
  });
});
