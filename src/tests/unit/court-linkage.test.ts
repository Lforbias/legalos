import { describe, expect, it } from "vitest";
import { courtCodeOfCnj, explainRobotMessage } from "@/server/services/court-linkage.service";
import { cnjLikeForCourt } from "@/server/services/eproc-case-sync.service";

describe("painel de vinculação", () => {
  it("identifica o tribunal pelo número CNJ", () => {
    expect(courtCodeOfCnj("0532100-26.2014.8.26.0271")).toBe("TJSP");
    expect(courtCodeOfCnj("1000123-45.2024.5.02.0001")).toBe("TRT2");
    expect(courtCodeOfCnj("5000123-45.2024.4.03.6100")).toBe("TRF3");
    expect(courtCodeOfCnj("0000001-00.2024.8.07.0001")).toBe("TJDFT");
    expect(courtCodeOfCnj("123")).toBeNull();
  });
  it("explica o timeout da busca em português", () => {
    expect(explainRobotMessage("Login validado; a sincronização do processo falhou: Falha ao aguardar o resultado do processo. page.waitForFunction: Timeout 120000ms exceeded.")).toMatch(/não apareceu no tribunal/);
    expect(explainRobotMessage("O TJSP informou que o processo 1 não foi encontrado neste sistema")).toMatch(/não foi encontrado/);
    expect(explainRobotMessage(null)).toBe("Sem detalhe registrado.");
  });
  it("monta o padrão CNJ do tribunal para a busca automática", () => {
    expect(cnjLikeForCourt("TJSP")).toBe("_______-__.____.8.26.____");
    expect(cnjLikeForCourt("TRT15")).toBe("_______-__.____.5.15.____");
    expect(cnjLikeForCourt("XYZ")).toBeNull();
    expect("0532100-26.2014.8.26.0271".length).toBe(cnjLikeForCourt("TJSP")!.length);
  });
  it("falha depois do login não vira 'o tribunal recusou o login'", () => {
    expect(explainRobotMessage("Login validado; a importação do acervo falhou: a gravação falhou no plano.")).toBe("a gravação falhou no plano.");
    expect(explainRobotMessage("Login validado; a sincronização do processo falhou: Novo login recusado pelo tribunal: senha inválida")).toMatch(/recusou o login/);
  });
});
