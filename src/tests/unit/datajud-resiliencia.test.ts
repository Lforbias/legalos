import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fetchDatajud, testDatajudKey } from "@/lib/datajud/client";
import { computeCnjCheck } from "@/lib/validation/br-documents";

const p = { sequence: "0001234", year: "2024", segment: "8", court: "26", origin: "0001" };
const CNJ = `${p.sequence}-${computeCnjCheck(p)}.2024.8.26.0001`;
const fast = { totalMs: 5_000, attemptMs: 200, delaysMs: [5, 5, 5] };

type Step = { status?: number; body?: unknown; hang?: boolean };
let steps: Step[] = [];
let calls: { url: string; body: string }[] = [];
let server: Server;
const prev = process.env.DATAJUD_BASE_URL;

const hit = (grau: string, name: string, at: string, orgao: string) => ({ _source: { grau, classe: { nome: `Classe ${grau}` }, orgaoJulgador: { nome: orgao }, movimentos: [{ codigo: 1, nome: name, dataHora: at }] } });
const ok = (hits: unknown[] = []) => ({ body: { hits: { hits } } });

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      calls.push({ url: req.url ?? "", body });
      const step = steps.length > 1 ? steps.shift()! : steps[0]!;
      if (step.hang) return;
      res.writeHead(step.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(step.body ?? {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.DATAJUD_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => { steps = []; calls = []; });
afterAll(() => {
  server.closeAllConnections();
  server.close();
  if (prev === undefined) delete process.env.DATAJUD_BASE_URL;
  else process.env.DATAJUD_BASE_URL = prev;
});

describe("DataJud: novas tentativas (servidor falso)", () => {
  it("insiste depois de tempo esgotado, 429, 502, 503, 504 e fila cheia, até responder", async () => {
    steps = [{ hang: true }, { status: 429 }, { status: 504 }, ok([hit("G1", "Distribuição", "2024-01-01T00:00:00Z", "1ª Vara")])];
    expect((await fetchDatajud(CNJ, "k", fast)).found).toBe(true);
    expect(calls).toHaveLength(4);
    calls = [];
    steps = [{ status: 502 }, { status: 503 }, { status: 500, body: { error: { type: "es_rejected_execution_exception" } } }, ok()];
    expect((await fetchDatajud(CNJ, "k", fast)).found).toBe(false);
    expect(calls).toHaveLength(4);
  });
  it("desiste contando as tentativas, com mensagem em português", async () => {
    steps = [{ status: 504 }];
    await expect(fetchDatajud(CNJ, "k", fast)).rejects.toMatchObject({ code: "TIMEOUT", message: expect.stringMatching(/HTTP 504.*4 tentativas/) });
    expect(calls).toHaveLength(4);
  });
  it("não repete chave recusada nem erro definitivo", async () => {
    steps = [{ status: 401 }];
    await expect(fetchDatajud(CNJ, "k", fast)).rejects.toMatchObject({ code: "AUTH" });
    steps = [{ status: 500 }];
    await expect(fetchDatajud(CNJ, "k", fast)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(calls).toHaveLength(2);
  });
  it("respeita o teto total", async () => {
    steps = [{ hang: true }];
    const t0 = Date.now();
    await expect(fetchDatajud(CNJ, "k", { totalMs: 300, attemptMs: 200, delaysMs: [5, 5, 5, 5, 5] })).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(Date.now() - t0).toBeLessThan(1_500);
  });
  it("aceita resposta parcial com registros e avisa", async () => {
    steps = [{ body: { timed_out: true, hits: { hits: [hit("G1", "Distribuição", "2024-01-01T00:00:00Z", "1ª Vara")] } } }];
    const r = await fetchDatajud(CNJ, "k", fast);
    expect(r.movements).toHaveLength(1);
    expect(r.warning).toMatch(/apenas parte/);
  });
  it("lê todos os graus; classe e órgão vêm do registro com andamento mais recente", async () => {
    steps = [ok([hit("G1", "Sentença", "2024-02-01T00:00:00Z", "1ª Vara"), hit("G2", "Acórdão", "2024-06-01T00:00:00Z", "3ª Câmara")]), ok()];
    const r = await fetchDatajud(CNJ, "k", fast);
    expect(r.movements.map((m) => [m.name, m.complements[0]])).toEqual([["Sentença", "1º grau"], ["Acórdão", "2º grau"]]);
    expect(r).toMatchObject({ grau: "G2", orgaoJulgador: "3ª Câmara" });
    expect(r.instances).toHaveLength(2);
    expect(JSON.parse(calls[0]!.body).size).toBeGreaterThan(1);
  });
  it("com 2º grau consulta também o STJ e junta; se o STJ falhar, importa a origem e avisa", async () => {
    const origem = ok([hit("G2", "Acórdão", "2024-06-01T00:00:00Z", "3ª Câmara")]);
    steps = [origem, ok([hit("SUP", "Decisão", "2025-01-01T00:00:00Z", "3ª Turma")])];
    const r = await fetchDatajud(CNJ, "k", fast);
    expect(calls.map((c) => c.url)).toEqual(["/api_publica_tjsp/_search", "/api_publica_stj/_search"]);
    expect(r.movements.map((m) => m.name)).toEqual(["Acórdão", "Decisão"]);
    steps = [origem, { status: 401 }];
    const falhou = await fetchDatajud(CNJ, "k", fast);
    expect(falhou.movements).toHaveLength(1);
    expect(falhou.warning).toMatch(/STJ falhou/);
  });
  it("o teste de conexão não usa o índice do TJSP", async () => {
    steps = [ok()];
    await testDatajudKey("k", fast);
    expect(calls[0]!.url).toBe("/api_publica_tjrr/_search");
  });
});
