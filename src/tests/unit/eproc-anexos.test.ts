import { afterAll, describe, expect, it } from "vitest";
import { chromium, type BrowserContext } from "playwright-core";
import { discoverEprocPortfolio } from "@/lib/robots/eproc/portfolio";
import { getEprocPortalTarget } from "@/lib/robots/eproc/targets";
import { EprocBrowserSession } from "../../../box-lab-ui/adapters/tjsp-eproc-browser-session.mjs";
import { normalizeProcessSync } from "../../../box-lab-ui/contracts/normalize-process-sync.mjs";

const ORIGIN = "https://eproc1g.tjsp.jus.br";
const CNJ = "1000001-11.2025.8.26.0100";
const browser = await chromium.launch({ args: ["--no-sandbox"] }).catch(() => null);
afterAll(async () => { await browser?.close(); });

type Reply = { body: Buffer | string; type?: string };
type Doc = { id: string; label: string; type: string };
type Out = {
  status: string; message: string;
  data: { events: { documents: { status: string; fileName: string; contentType: string | null }[] }[]; incremental: { documentsSaved: unknown[] }; readOnly: true };
};

const link = (d: Doc) => `<a href="controlador.php?acao=acessar_documento&doc=${d.id}&evento=1" title="Visualizar documento ${d.label} do tipo ${d.type}">${d.label}</a>`;
const table = (docs: Doc[]) => `<table id="tblEventos"><tr><td>1</td><td>01/12/2026</td><td>Petição ${docs.map(link).join(" ")}</td></tr></table>`;
const home = `<input id="txtNumProcessoPesquisaRapida" onkeydown="if(event.key==='Enter')location.href='controlador.php?acao=processo'">`;

/** Páginas respondidas pela rota e anexos por um pedido de mentira: nada sai para o tribunal. */
async function setup(processHtml: string, file: (url: URL) => Reply, options: Record<string, unknown> = {}) {
  if (!browser) throw new Error("chromium indisponível");
  const context = await browser.newContext();
  await context.route("**/*", (route) => {
    const acao = new URL(route.request().url()).searchParams.get("acao");
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><html><body>${acao === "processo" ? processHtml : home}</body></html>` });
  });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/eproc/`);
  const saved = new Map<string, Buffer>();
  const states = new Map<string, { documents: Record<string, Record<string, unknown>> }>();
  const session = new EprocBrowserSession({
    tribunal: "TJSP", hostname: "eproc1g.tjsp.jus.br", syncStates: states,
    saveDocument: async (key: string, bytes: Buffer) => { saved.set(key, bytes); }, ...options,
  });
  session.context = {
    pages: () => context.pages(),
    request: {
      get: async (url: string) => {
        const reply = file(new URL(url));
        return { ok: () => true, status: () => 200, url: () => url, headers: () => ({ "content-type": reply.type ?? "application/octet-stream" }), body: async () => Buffer.from(reply.body) };
      },
    },
  } as unknown as BrowserContext;
  session.page = page;
  const lookup = async () => { await page.goto(`${ORIGIN}/eproc/`); return await session.lookup(CNJ) as Out; };
  return { lookup, saved, states, close: () => context.close() };
}

const cover = `<fieldset id="fldCapa">${CNJ}</fieldset>`;
const pdf = "%PDF-1.4 peca";
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const mp4 = Buffer.from("\0\0\0\x18ftypisom0000", "latin1");

describe.skipIf(!browser)("eproc: anexos", () => {
  it("imagem e vídeo entram com o tipo certo, inclusive dentro da moldura e rotulados como pdf", async () => {
    const docs = [{ id: "1", label: "END3", type: "jpg" }, { id: "2", label: "VIDEO4", type: "mp4" }, { id: "3", label: "COMP5", type: "pdf" }];
    const t = await setup(cover + table(docs), (url) => {
      if (url.searchParams.get("acao") === "acessar_documento_implementacao") return { body: jpg, type: "image/jpeg" };
      if (url.searchParams.get("doc") === "2") return { body: mp4, type: "video/mp4" };
      return { body: `<html><iframe src="controlador.php?acao=acessar_documento_implementacao&amp;doc=${url.searchParams.get("doc")}"></iframe></html>`, type: "text/html" };
    });
    try {
      const out = await t.lookup();
      expect(out.data.events[0]!.documents.map((d) => [d.status, d.fileName, d.contentType])).toEqual([
        ["saved", "1_END3.jpg", "image/jpeg"], ["saved", "1_VIDEO4.mp4", "video/mp4"], ["saved", "1_COMP5.jpg", "image/jpeg"],
      ]);
      const contract = normalizeProcessSync({ requestId: "r", status: "succeeded", target: { tribunal: "TJSP", system: "EPROC" }, result: out.data }) as { documents: { mediaType: string }[] };
      expect(contract.documents.map((d) => d.mediaType)).toEqual(["image/jpeg", "video/mp4", "image/jpeg"]);
    } finally { await t.close(); }
  }, 30_000);

  it("um anexo que sempre falha não trava a fila: os outros entram nas rodadas seguintes", async () => {
    const docs = Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), label: `DOC${i + 1}`, type: "jpg" }));
    const t = await setup(cover + table(docs), (url) => url.searchParams.get("doc") === "1" ? { body: "<html>erro</html>", type: "text/html" } : { body: jpg });
    try {
      for (let i = 0; i < 3; i += 1) await t.lookup();
      expect(t.saved.size).toBe(11);
    } finally { await t.close(); }
  }, 60_000);

  it("acima do antigo limite de 100 MB é salvo; recusado pelo limite antigo e 'salvo' que sumiu voltam à fila", async () => {
    const big = Buffer.alloc(101 * 1024 * 1024);
    big.write(pdf);
    const stored = new Set<string>();
    const t = await setup(cover + table([{ id: "1", label: "PET1", type: "pdf" }]), () => ({ body: big }), { isStored: async (key: string) => stored.has(key) });
    try {
      await t.lookup();
      expect([...t.saved.values()][0]!.length).toBe(big.length);
      expect((await t.lookup()).data.incremental.documentsSaved).toHaveLength(1); // o destino não tem: baixa de novo
      const [key, entry] = Object.entries([...t.states.values()][0]!.documents)[0]!;
      stored.add(key);
      expect((await t.lookup()).data.incremental.documentsSaved).toHaveLength(0);
      Object.assign(entry, { status: "skipped", lastError: "LegalOS: arquivo acima do limite de 8 MB." });
      expect((await t.lookup()).data.incremental.documentsSaved).toHaveLength(1);
    } finally { await t.close(); }
  }, 60_000);

  it("tabela de eventos que chega depois da capa é lida; sem tabela, a mensagem diz o motivo", async () => {
    const late = `${cover}<script>setTimeout(()=>document.body.insertAdjacentHTML('beforeend', '${table([])}'),800)</script>`;
    const t = await setup(late, () => ({ body: pdf }));
    try { expect((await t.lookup()).status).toBe("succeeded"); } finally { await t.close(); }
    const empty = await setup(cover, () => ({ body: pdf }));
    try { expect((await empty.lookup()).message).toMatch(/tabela de eventos não apareceu/); } finally { await empty.close(); }
  }, 60_000);

  it("acervo de uma página só, com o total no título da tabela, conta como completo", async () => {
    const context = await browser!.newContext();
    await context.route("**/*", (route) => {
      const acao = new URL(route.request().url()).searchParams.get("acao");
      const body = acao === "relatorio_processo_procurador_listar"
        ? `<table><caption>Lista de Processos (1 registro):</caption><tr><td>${CNJ}</td></tr></table>`
        : `${home}<a href="controlador.php?acao=relatorio_processo_procurador_listar">Relação</a>`;
      return route.fulfill({ contentType: "text/html; charset=utf-8", body });
    });
    try {
      const page = await context.newPage();
      await page.goto(`${ORIGIN}/eproc/`);
      const session = new EprocBrowserSession({ tribunal: "TJSP", hostname: "eproc1g.tjsp.jus.br" });
      session.context = context;
      session.page = page;
      expect(await session.discoverProcessNumbers()).toMatchObject({ completeListRead: true, processNumbers: [CNJ] });
    } finally { await context.close(); }
  }, 30_000);
});

describe.skipIf(!browser)("eproc: acervo lido pelo robô", () => {
  const target = getEprocPortalTarget("tjsp-1g")!;
  const second = "1000002-11.2025.8.26.0100";

  async function discover(list: string) {
    const context = await browser!.newContext();
    await context.route("**/*", (route) => {
      const acao = new URL(route.request().url()).searchParams.get("acao");
      const body = acao === "relatorio_processo_procurador_listar" ? list : `${home}<a href="controlador.php?acao=relatorio_processo_procurador_listar">Relação</a>`;
      return route.fulfill({ contentType: "text/html; charset=utf-8", body });
    });
    try {
      const page = await context.newPage();
      await page.goto(`${ORIGIN}/eproc/`);
      return await discoverEprocPortfolio(page, target);
    } finally { await context.close(); }
  }
  const list = (caption: string) => `<table><caption>${caption}</caption><tr><td>${CNJ}</td></tr></table>`;

  it("o total no título da tabela decide se a página única é o acervo inteiro", async () => {
    expect(await discover(list("Lista de Processos (1 registro):"))).toMatchObject({ complete: true, numbers: [CNJ] });
    expect(await discover(list("Lista de Processos (1.200 registros - 1 a 50):"))).toMatchObject({ complete: false });
  }, 30_000);

  it("link 'próximo' que leva a outra ação não é paginação", async () => {
    expect(await discover(`${list("Lista de Processos (2 registros):")}<a href="controlador.php?acao=outra_coisa" title="Próxima Página">›</a>`))
      .toMatchObject({ complete: false, pagesRead: 1, message: expect.stringContaining("informa 2") });
  }, 30_000);

  it("espera a próxima página que demora mais de 5 segundos", async () => {
    const slow = `<table><tr><td id="n">${CNJ}</td></tr></table><a href="#" title="Próxima Página" onclick="this.className='disabled';setTimeout(()=>document.getElementById('n').textContent='${second}',7000);return false">›</a>`;
    expect(await discover(slow)).toMatchObject({ complete: true, pagesRead: 2, numbers: [CNJ, second] });
  }, 40_000);
});
