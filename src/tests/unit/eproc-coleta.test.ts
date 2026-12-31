import { afterAll, describe, expect, it, vi } from "vitest";
import { chromium, type Page } from "playwright-core";
import { readEprocNotices } from "@/lib/robots/eproc/notices";
import { getEprocPortalTarget } from "@/lib/robots/eproc/targets";
import { sourceKeyOf } from "@/lib/judicial/communication";
import { inboxEprocNotices } from "@/server/robots/eproc-notices";
import { EprocBrowserSession, isCourtSystemPage } from "../../../box-lab-ui/adapters/tjsp-eproc-browser-session.mjs";

const ingest = vi.hoisted(() => vi.fn());
/** Banco de mentira: o suficiente para a identidade das intimações. */
const store = vi.hoisted(() => ({ notices: new Map<string, string>(), events: [] as { noticeId: string; data: Record<string, unknown> }[], lastNoticesAt: new Date() as Date | null }));
vi.mock("@/lib/db/client", () => ({
  db: {
    portalAccess: { findFirst: async () => ({ lastNoticesAt: store.lastNoticesAt }) },
    courtNotice: { findFirst: async ({ where }: { where: { externalKey: string } }) => (store.notices.has(where.externalKey) ? { id: store.notices.get(where.externalKey)! } : null) },
    noticeEvent: {
      findMany: async ({ where }: { where: { noticeId: string } }) => store.events.filter((e) => e.noticeId === where.noticeId),
      create: async ({ data }: { data: { noticeId: string; data: Record<string, unknown> } }) => { store.events.push(data); },
    },
  },
}));
vi.mock("@/server/judicial/communication-ingest", () => ({ ingestCommunication: ingest }));

const ORIGIN = "https://eproc1g.tjsp.jus.br";
const target = getEprocPortalTarget("tjsp-1g")!;
const browser = await chromium.launch({ args: ["--no-sandbox"] }).catch(() => null);
afterAll(async () => { await browser?.close(); });

/** Tudo é respondido aqui; nenhum pedido sai para o tribunal. */
async function fixture(pages: (url: URL) => string, fn: (page: Page) => Promise<void>) {
  if (!browser) throw new Error("chromium indisponível");
  const context = await browser.newContext();
  await context.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><html><body>${pages(new URL(route.request().url()))}</body></html>` }));
  try { await fn(await context.newPage()); } finally { await context.close(); }
}

const CNJ = (n: number) => `100000${n}-11.2025.8.26.0100`;
const table = (head: string[], rows: string[][], caption = "") => `<table>${caption ? `<caption>${caption}</caption>` : ""}<tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table>`;
const HEAD = ["Processo", "Evento", "Data de envio", "Prazo"];
const row = (n: number) => [CNJ(n), "Intimação expedida", "01/12/2026", "15 dias"];

/** Relatório sem o link de intimações; o painel tem. */
const site = (list: (url: URL) => string) => (url: URL) => {
  const acao = url.searchParams.get("acao");
  if (acao === "relatorio") return `<a href="controlador.php?acao=painel_adv_listar">Painel</a><p>Relação</p>`;
  if (acao === "painel_adv_listar") return `<a href="controlador.php?acao=citacao_listar">Citações/Intimações</a>`;
  if (acao === "citacao_listar") return list(url);
  return "";
};
const read = async (page: Page) => {
  await page.goto(`${ORIGIN}/eproc/controlador.php?acao=relatorio`);
  return readEprocNotices(page, target);
};

describe.skipIf(!browser)("eproc: lista de citações/intimações", () => {
  it("volta ao painel e lê todas as páginas", async () => {
    const two = `${table(HEAD, [row(1)], "Intimações (2 registros)")}<a href="#" title="Próxima Página" onclick="document.querySelector('td').textContent='${CNJ(2)}';this.remove();return false">›</a>`;
    await fixture(site(() => two), async (page) => {
      const out = await read(page);
      expect(out).toMatchObject({ recognized: true, truncated: false });
      expect(out!.rows.map((r) => r.processNumber)).toEqual([CNJ(1), CNJ(2)]);
    });
  }, 30_000);

  it("faltam linhas e não há próxima página: parcial", async () => {
    await fixture(site(() => table(HEAD, [row(1)], "Intimações (40 registros)")), async (page) => {
      expect(await read(page)).toMatchObject({ recognized: true, truncated: true });
    });
  }, 30_000);

  it("linha sem CNJ e total de outro quadro não deixam a rodada parcial", async () => {
    const html = `<table><caption>Outra lista (900 registros)</caption><tr><th>Nome</th></tr></table>${table(HEAD, [row(1), ["—", "x", "y", "z"]], "Intimações (2 registros)")}`;
    await fixture(site(() => html), async (page) => {
      expect(await read(page)).toMatchObject({ recognized: true, truncated: false });
    });
  }, 30_000);

  const panel = (acao: string) => (url: URL) => {
    const current = url.searchParams.get("acao");
    if (current === "relatorio") return `<table><tr><td>Processos pendentes de citação/intimação</td><td><a href="controlador.php?acao=${acao}">1</a></td></tr></table>`;
    return current === acao ? table(HEAD, [row(1)], "Intimações (1 registro)") : "";
  };

  it("rótulo no singular: não abre a lista, só registra o link no diagnóstico", async () => {
    await fixture(panel("citacao_intimacao_listar"), async (page) => {
      const lines: string[] = [];
      await page.goto(`${ORIGIN}/eproc/controlador.php?acao=relatorio`);
      expect(await readEprocNotices(page, target, (l) => lines.push(l))).toBeNull();
      expect(lines.join("\n")).toContain("citacao_intimacao_listar");
    });
  }, 30_000);

  it("diagnóstico só registra cabeçalho declarado, nunca a primeira linha de dados", async () => {
    await fixture(() => `<table><tr><td>Processo</td><td>Pessoa Exemplo</td></tr></table><table><tr><th>Processo</th><th>Órgão</th></tr></table>`, async (page) => {
      const lines: string[] = [];
      await page.goto(`${ORIGIN}/eproc/controlador.php?acao=relatorio`);
      expect(await readEprocNotices(page, target, (l) => lines.push(l))).toBeNull();
      expect(lines.join("\n")).toContain("cabeçalho: Processo | Órgão");
      expect(lines.join("\n")).not.toContain("Pessoa Exemplo");
    });
  }, 30_000);

  it("colunas não reconhecidas: recognized=false; sem link no painel: null", async () => {
    await fixture(site(() => table(["Processo", "Coisa"], [[CNJ(1), "x"]])), async (page) => {
      expect(await read(page)).toMatchObject({ recognized: false, rows: [] });
    });
    await fixture(() => "<p>nada</p>", async (page) => { expect(await read(page)).toBeNull(); });
  }, 30_000);
});

describe("eproc: gravação das intimações", () => {
  const ctx = {} as Parameters<typeof inboxEprocNotices>[0]["ctx"];
  const base = { processNumber: CNJ(1), event: "Intimação", eventDate: "01/12/2026", deadline: null };
  const run = (rows: Parameters<typeof inboxEprocNotices>[0]["rows"]) => inboxEprocNotices({ ctx, target: "tjsp-1g", courtCode: "TJSP", rows });

  /** Grava como a porta única faria e devolve quantas entraram. */
  const fake = async (_ctx: unknown, c: { sourceSystem: string; officialId: string }, o: { evidence?: Record<string, unknown> }) => {
    const key = sourceKeyOf(c.sourceSystem, c.officialId);
    if (store.notices.has(key)) return { outcome: "KNOWN" };
    store.notices.set(key, key);
    store.events.push({ noticeId: key, data: o.evidence ?? {} });
    return { outcome: "CREATED" };
  };
  const reset = () => { store.notices.clear(); store.events.length = 0; store.lastNoticesAt = new Date(); ingest.mockReset().mockImplementation(fake); };

  it("gêmeas (mesmo processo, evento e data) não duplicam quando uma sai da lista, e o texto leva o CNJ", async () => {
    reset();
    const a = { ...base, extra: "Autor" }, b = { ...base, extra: "Réu" };
    expect(await run([a, b])).toBe(2);
    expect(await run([b])).toBe(0);
    expect(await run([a])).toBe(0);
    expect(await run([b, a])).toBe(0);
    expect(ingest.mock.calls[0]![1].content).toContain("Processo: 1000001");
  });

  it("registro antigo sem o resto da linha é adotado por uma só", async () => {
    reset();
    await run([base]);
    store.events.length = 0;
    expect(await run([{ ...base, extra: "Autor" }, { ...base, extra: "Réu" }])).toBe(1);
    expect(await run([{ ...base, extra: "Autor" }])).toBe(0);
  });

  it("primeira leitura do acesso: o estoque antigo entra sem webhook nem fluxo; o recente dispara", async () => {
    reset();
    store.lastNoticesAt = null;
    const today = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
    await run([{ ...base, eventDate: "01/12/2020" }, { ...base, processNumber: CNJ(2), eventDate: today }]);
    expect(ingest.mock.calls.map((c) => c[2].quiet)).toEqual([true, false]);
  });

  it("falha numa linha: grava as outras e lança erro", async () => {
    reset();
    ingest.mockReset().mockRejectedValueOnce(new Error("x")).mockResolvedValue({ outcome: "CREATED" });
    await expect(run([base, { ...base, processNumber: CNJ(2) }])).rejects.toThrow(/1 de 2/);
    expect(ingest).toHaveBeenCalledTimes(2);
  });
});

describe("eproc: consulta do processo", () => {
  const number = CNJ(1);
  const processPage = `<fieldset id="fldCapa">${number}</fieldset><table id="tblEventos"><tr><td>3</td><td>01/12/2026</td><td>Sentença</td></tr></table>`;
  const home = `<input id="txtNumProcessoPesquisaRapida" onkeydown="if(event.key==='Enter')setTimeout(()=>location.href='controlador.php?acao=processo',300)"><div>Nenhum processo encontrado</div>`;

  it.skipIf(!browser)("aviso já presente antes da pesquisa não vira 'não encontrado'; histórico incompleto é gravado sem avançar o ponto", async () => {
    await fixture((url) => (url.searchParams.get("acao") === "processo" ? processPage : home), async (page) => {
      await page.goto(`${ORIGIN}/eproc/`);
      const states = new Map<string, { lastSeenEventNumber?: number; events?: object }>();
      const session = new EprocBrowserSession({ tribunal: "TJSP", hostname: "eproc1g.tjsp.jus.br", syncStates: states });
      session.context = page.context();
      session.page = page;
      const out = await session.lookup(number) as { status: string; message: string; data: { completeEventHistory: boolean; events: unknown[] } };
      expect(out.status).toBe("succeeded");
      expect(out.data.completeEventHistory).toBe(false);
      expect(out.message).toMatch(/incompleta/);
      const state = [...states.values()][0]!;
      expect(state.lastSeenEventNumber).toBe(0);
      expect(Object.keys(state.events!)).toEqual(["3"]);
    });
  }, 30_000);

  it("tela de login ou de erro não passa por documento; a peça que cita 'acesso negado' passa", () => {
    const html = (body: string) => Buffer.from(`<html><body>${body}</body></html>`);
    expect(isCourtSystemPage(html(`<form><input type="password"></form>`))).toBe(true);
    expect(isCourtSystemPage(html("Sua sessão expirou."))).toBe(true);
    expect(isCourtSystemPage(html(`SENTENÇA. ${"Foi alegado acesso negado ao serviço. ".repeat(40)}`))).toBe(false);
  });
});
