import { describe, expect, it } from "vitest";
import { esajReadProcess, parseEsajShow, type EsajHttp } from "@/lib/robots/esaj/consulta";
import { getCourtByCode } from "@/lib/judicial/court-catalog";
import { esajShowPage, fakeEsaj } from "../fixtures/esaj-samples";

const N = "1008335-03.2019.8.26.0009";
const MAINTENANCE = "<html><body><h1>Sistema em manutenção</h1></body></html>";
const show = esajShowPage({ number: N, codigo: "C1" });
const http = (first: string, movs: string): EsajHttp => async (url) => ({ url, status: 200, body: url.includes("search.do") ? first : movs });

describe("e-SAJ: página não reconhecida é erro", () => {
  it("busca com página estranha não vira 'não encontrado'", () => {
    expect(() => parseEsajShow(MAINTENANCE, N)).toThrow(expect.objectContaining({ code: "PARSE" }));
  });

  it("lista de movimentações estranha ou vazia não vira '0 movimentações'", async () => {
    await expect(esajReadProcess(N, { http: http(show, MAINTENANCE) })).rejects.toMatchObject({ code: "PARSE" });
    await expect(esajReadProcess(N, { http: http(show, "") })).rejects.toMatchObject({ code: "PARSE" });
  });

  it("script de reCAPTCHA numa página de processo não é bloqueio; sozinho, é", async () => {
    const script = '<script src="https://www.google.com/recaptcha/api.js"></script><div class="g-recaptcha"></div>';
    const fake = fakeEsaj({ [N]: { codigo: "C1", movs: [{ date: "01/08/2023", title: "Distribuído" }] } });
    const withScript: EsajHttp = async (url) => { const r = await fake.http(url); return { ...r, body: r.body + script }; };
    await expect(esajReadProcess(N, { http: withScript })).resolves.toMatchObject({ reachedEnd: true });
    await expect(esajReadProcess(N, { http: http(script, "") })).rejects.toMatchObject({ code: "BLOCKED" });
  });

  it("TJPR e TJMS não são anunciados como conectáveis", () => {
    for (const code of ["TJPR", "TJMS"]) expect(getCourtByCode(code)?.integrationStatus).toBe("CATALOG_ONLY");
  });
});
