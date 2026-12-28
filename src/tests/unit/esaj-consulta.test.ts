import { describe, expect, it } from "vitest";
import { esajCnjParts, esajReadProcess, esajSearchUrl, EsajError, parseEsajMovements, parseEsajShow } from "@/lib/robots/esaj/consulta";
import { esajMovPage, esajNotFoundPage, esajSecretPage, esajShowPage, fakeEsaj, type SampleMov } from "../fixtures/esaj-samples";

const N = "1008335-03.2019.8.26.0009";
const hist = (n: number): SampleMov[] => Array.from({ length: n }, (_, i) => ({ date: `${String(28 - (i % 28)).padStart(2, "0")}/07/2023`, title: `Movimento ${n - i}`, complement: i % 3 ? `Complemento ${n - i}` : undefined, movId: i % 2 ? 1000 + n - i : undefined }));

describe("e-SAJ consulta pública", () => {
  it("monta a busca só para processos do TJSP", () => {
    expect(esajCnjParts("10083350320198260009")).toEqual({ numeroDigitoAno: "1008335-03.2019", foro: "0009", full: N });
    expect(esajCnjParts("0001111-22.2025.5.15.0001")).toBeNull();
    const u = new URL(esajSearchUrl(N));
    expect(u.origin + u.pathname).toBe("https://esaj.tjsp.jus.br/cpopg/search.do");
    expect(u.searchParams.get("foroNumeroUnificado")).toBe("0009");
    expect(u.searchParams.getAll("dadosConsulta.valorConsultaNuUnificado")).toEqual([N, "UNIFICADO"]);
    expect(() => esajSearchUrl("0001111-22.2025.5.15.0001")).toThrow(EsajError);
  });

  it("lê o cabeçalho com acentos e data de distribuição", () => {
    const h = parseEsajShow(esajShowPage({ number: N, codigo: "090016C1P0000" }), N);
    expect(h).toMatchObject({ codigo: "090016C1P0000", number: N, className: "Procedimento Comum Cível", subject: "Indenização por Dano Moral", courtUnit: "3ª Vara Cível", claimValue: "R$ 10.000,00", status: "Em andamento" });
    expect(h.distributedAt?.toISOString()).toBe("2019-08-15T20:18:00.000Z");
  });

  it("reconhece segredo de justiça, processo inexistente e página de outro número", () => {
    const code = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as EsajError).code; } return null; };
    expect(code(() => parseEsajShow(esajSecretPage({ number: N, codigo: "X1" }), N))).toBe("SECRET");
    expect(code(() => parseEsajShow(esajNotFoundPage, N))).toBe("NOT_FOUND");
    expect(code(() => parseEsajShow(esajShowPage({ number: "1000000-00.2020.8.26.0100", codigo: "X1" }), N))).toBe("PARSE");
  });

  it("lê as linhas, o complemento e o cursor (input na 1ª página, tr nas seguintes)", () => {
    const movs: SampleMov[] = [
      { date: "01/08/2023", title: "Arquivado Definitivamente", complement: "PROCEDENTE - COM CITA&Ccedil;&Atilde;O" },
      { date: "01/08/2023", title: "Certidão de Cartório Expedida", complement: "Certid&atilde;o de Cart&oacute;rio", movId: 148924128 },
    ];
    const p1 = parseEsajMovements(esajMovPage(movs, { first: true, nextCursor: "abc" }));
    expect(p1.nextCursor).toBe("abc");
    expect(p1.movements[0]).toMatchObject({ title: "Arquivado Definitivamente", complement: "PROCEDENTE - COM CITAÇÃO" });
    expect(p1.movements[0]!.externalId).toMatch(/^h:[a-f0-9]{24}$/);
    expect(p1.movements[1]).toMatchObject({ externalId: "mov:148924128", title: "Certidão de Cartório Expedida", complement: "Certidão de Cartório" });
    expect(p1.movements[1]!.date?.toISOString()).toBe("2023-08-01T15:00:00.000Z");
    expect(parseEsajMovements(esajMovPage(movs, { first: false, nextCursor: "def" })).nextCursor).toBe("def");
    expect(parseEsajMovements(esajMovPage(movs, { first: false, nextCursor: null })).nextCursor).toBeNull();
    // o mesmo texto lido de novo gera o mesmo id
    expect(parseEsajMovements(esajMovPage(movs, { first: false, nextCursor: null })).movements[0]!.externalId).toBe(p1.movements[0]!.externalId);
  });

  it("lê todo o histórico, depois só o que é novo; nunca pede documento nem intimação", async () => {
    const all = hist(23);
    const { http, calls } = fakeEsaj({ [N]: { codigo: "C1", movs: all } });
    const full = await esajReadProcess(N, { http });
    expect(full.movements.map((m) => m.title)).toEqual(all.map((m) => m.title));
    expect(full).toMatchObject({ reachedEnd: true, stoppedAtKnown: false, pages: 5 });

    const known = new Set(full.movements.slice(0, 10).map((m) => m.externalId));
    const newer = [{ date: "02/08/2023", title: "Movimento novo" }, ...all];
    const fake2 = fakeEsaj({ [N]: { codigo: "C1", movs: newer } });
    const inc = await esajReadProcess(N, { http: fake2.http, known });
    expect(inc.movements.map((m) => m.title)).toEqual(["Movimento novo"]);
    expect(inc).toMatchObject({ stoppedAtKnown: true, reachedEnd: false, pages: 1 });

    for (const u of [...calls, ...fake2.calls]) {
      expect(u).toMatch(/^https:\/\/esaj\.tjsp\.jus\.br\/cpopg\/(search\.do|carregarMovimentacoesAjax\.do)\?/);
      expect(u).not.toMatch(/intimac|pastaDigital|abrirDocumento|receber|Hash/i);
    }
  });

  it("respeita o limite de páginas e trata recusa do tribunal como bloqueio", async () => {
    const { http } = fakeEsaj({ [N]: { codigo: "C1", movs: hist(30) } });
    const r = await esajReadProcess(N, { http, maxPages: 2 });
    expect(r.movements).toHaveLength(10);
    expect(r.reachedEnd).toBe(false);
    const blocked = fakeEsaj({}, { status: 429 });
    await expect(esajReadProcess(N, { http: blocked.http })).rejects.toMatchObject({ code: "BLOCKED", retryable: true });
  });
});
