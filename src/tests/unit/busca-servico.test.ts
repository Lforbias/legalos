import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeCnjCheck, formatCnj } from "@/lib/validation/br-documents";
import { djenItem, djenPage } from "../fixtures/djen-samples";

vi.mock("server-only", () => ({}));

/** Banco falso: só as consultas que o serviço faz, e só em tabelas audience_*. */
const banco = vi.hoisted(() => ({
  ligada: true,
  cache: new Map<string, { payload: unknown; expira: number }>(),
  remocoes: [] as { id: string; kind: string; target: string; status: string }[],
  eventos: 0,
  comandos: [] as string[],
}));
vi.mock("@/server/audience/store", () => ({
  uid: () => `00000000-0000-4000-8000-${String(banco.remocoes.length).padStart(12, "0")}`,
  event: async () => void banco.eventos++,
  sql: async (q: string, ...v: unknown[]) => {
    banco.comandos.push(q);
    const pausa = banco.cache.get("pausa");
    const pausaAtiva = pausa && pausa.expira > Date.now() ? new Date(pausa.expira) : null;
    if (q.startsWith("SELECT busca_enabled")) return [{ busca_enabled: banco.ligada, legal_approved: true, pausa: pausaAtiva }];
    if (q.startsWith("SELECT expires_at")) return pausaAtiva ? [{ expires_at: pausaAtiva }] : [];
    if (q.startsWith("SELECT payload")) {
      const c = banco.cache.get(v[0] as string);
      return c && c.expira > Date.parse(v[1] as string) ? [{ payload: structuredClone(c.payload) }] : [];
    }
    if (q.startsWith("INSERT INTO audience_busca_cache(key,payload,expires_at)")) return void banco.cache.set("pausa", { payload: {}, expira: Date.now() + (v[0] as number) * 1000 }), [];
    if (q.startsWith("INSERT INTO audience_busca_cache")) return void banco.cache.set(v[0] as string, { payload: JSON.parse(v[1] as string), expira: Date.parse(v[2] as string) + (v[3] as number) * 60_000 }), [];
    if (q.startsWith("DELETE FROM audience_busca_cache")) return [];
    if (q.startsWith("SELECT kind,target")) return banco.remocoes.filter((r) => r.status !== "recusada" && (v[0] as string[]).includes(r.target));
    if (q.startsWith("INSERT INTO audience_busca_removals")) return void banco.remocoes.push({ id: v[0] as string, kind: v[1] as string, target: v[2] as string, status: "pendente" }), [];
    throw new Error(`consulta inesperada: ${q}`);
  },
}));

import { zerarLimites } from "@/server/busca/fonte";
import { buscarDecisoes, consultarOab, consultarProcesso, pedirRemocao } from "@/server/busca/service";
import { LIMITES } from "@/lib/busca/types";
import { emSegredo, textoLimpo, trechoDe } from "@/lib/busca/texto";
import { chaveIp } from "@/lib/busca/ip";

const cnj = (seq: number) => {
  const p = { sequence: String(seq).padStart(7, "0"), year: "2025", segment: "8", court: "26", origin: "0100" };
  return `${p.sequence}${computeCnjCheck(p)}${p.year}${p.segment}${p.court}${p.origin}`;
};
const A = cnj(1);
const B = cnj(2);
const agora = new Date("2026-12-29T15:00:00Z");
const anonimo = { ip: "1.1.1.1", comConta: false };
const conta = { ip: "1.1.1.1", comConta: true };

/** Transporte falso: registra as URLs e responde sempre o mesmo. */
function fonte(itens: unknown[], status = 200, total?: number) {
  const urls: string[] = [];
  const http = async (url: string) => {
    urls.push(url);
    return { status, body: status === 200 ? djenPage(itens, total ?? itens.length) : "recusado" };
  };
  return { urls, http };
}
const pub = (over: Record<string, unknown> = {}) => djenItem({ numero_processo: A, data_disponibilizacao: "2026-12-20", ...over });
const advogado = { destinatarioadvogados: [{ advogado: { nome: "Advogada de Teste", numero_oab: "012345", uf_oab: "BA" } }] };
const remover = (tipo: "processo" | "oab" | "publicacao", alvo: string) => pedirRemocao({ tipo, alvo, nome: "Pessoa Teste", email: "teste@example.com", motivo: "Peço a remoção." }, anonimo);

beforeEach(() => {
  banco.ligada = true;
  banco.cache.clear();
  banco.remocoes.length = 0;
  banco.eventos = 0;
  banco.comandos.length = 0;
  zerarLimites("1.1.1.1");
});

describe("LegalOS Busca — processo", () => {
  it("valida o número, respeita o interruptor e não chama a fonte", async () => {
    const f = fonte([pub()]);
    const errado = await consultarProcesso(`${A.slice(0, 19)}${(Number(A[19]) + 1) % 10}`, anonimo, { http: f.http });
    expect(errado).toMatchObject({ ok: false, codigo: "ENTRADA_INVALIDA" });
    banco.ligada = false;
    expect(await consultarProcesso(A, anonimo, { http: f.http })).toMatchObject({ ok: false, codigo: "DESLIGADA" });
    expect(f.urls).toHaveLength(0);
  });

  it("só entrega teor com conta, usa o cache e conta o funil", async () => {
    const f = fonte([pub({ texto: "Intime-se o autor, CPF 123.456.789-09." }), pub({ id: 2, ativo: false }), pub({ id: 3, texto: "Processo em segredo de justiça." })]);
    const semConta = await consultarProcesso(formatCnj(A), anonimo, { http: f.http, agora });
    const comConta = await consultarProcesso(A, conta, { http: f.http, agora });
    if (!semConta.ok || !comConta.ok) throw new Error("esperava sucesso");
    expect(f.urls).toHaveLength(1);
    expect(f.urls[0]).toContain(`numeroProcesso=${A}`);
    expect(f.urls[0]).toContain("dataDisponibilizacaoInicio=2025-12-29");
    expect(semConta.dados.publicacoes.map((p) => [p.id, p.temTeor, p.teor])).toEqual([["900001", true, null], ["3", false, null]]);
    expect(comConta.dados.publicacoes[0]!.teor).toBe("Intime-se o autor, CPF [CPF].");
    expect(comConta.dados.publicacoes[1]!.teor).toBeNull();
    expect(semConta.dados).toMatchObject({ numero: formatCnj(A), tribunal: "TRT5", parcial: false });
    expect(banco.eventos).toBe(2);
  });

  it("descarta outro processo; se nenhum bater, a fonte ignorou o filtro", async () => {
    const misto = await consultarProcesso(A, anonimo, { http: fonte([pub(), pub({ id: 2, numero_processo: B })]).http, agora });
    expect(misto.ok && misto.dados.publicacoes.map((p) => p.id)).toEqual(["900001"]);
    expect(misto.ok && misto.dados.parcial).toBe(true);
    banco.cache.clear();
    expect(await consultarProcesso(A, anonimo, { http: fonte([pub({ numero_processo: B })]).http, agora })).toMatchObject({ ok: false, codigo: "FONTE_INDISPONIVEL" });
    expect(banco.cache.size).toBe(0);
  });

  it("sem publicação é sucesso com lista vazia", async () => {
    const r = await consultarProcesso(A, anonimo, { http: fonte([]).http, agora });
    expect(r.ok && r.dados.publicacoes).toEqual([]);
  });

  it.each([403, 429])("em %i para, grava a pausa e não insiste", async (status) => {
    const f = fonte([], status);
    expect(await consultarProcesso(A, anonimo, { http: f.http, agora })).toMatchObject({ ok: false, codigo: "FONTE_BLOQUEOU" });
    expect(await consultarProcesso(B, anonimo, { http: f.http, agora })).toMatchObject({ ok: false, codigo: "FONTE_PAUSADA" });
    expect(f.urls).toHaveLength(1);
  });

  it("erro 500 não repete, não pausa e não vai para o cache", async () => {
    const f = fonte([], 500);
    expect(await consultarProcesso(A, anonimo, { http: f.http, agora })).toMatchObject({ ok: false, codigo: "FONTE_INDISPONIVEL" });
    expect(f.urls).toHaveLength(1);
    expect(banco.cache.size).toBe(0);
    expect(banco.eventos).toBe(0);
  });

  it("limita por IP e o total do site; cache não gasta o total", async () => {
    const f = fonte([]);
    for (let i = 1; i <= LIMITES.djenPorMinuto; i++) expect((await consultarProcesso(cnj(i), { ip: `10.0.0.${i}`, comConta: false }, { http: f.http, agora })).ok).toBe(true);
    expect(await consultarProcesso(cnj(99), anonimo, { http: f.http, agora })).toMatchObject({ ok: false, codigo: "LIMITE", tentarEmSeg: 60 });
    for (let i = 1; i < LIMITES.porIpPorHora; i++) expect((await consultarProcesso(cnj(1), anonimo, { http: f.http, agora })).ok).toBe(true);
    expect(await consultarProcesso(cnj(1), anonimo, { http: f.http, agora })).toMatchObject({ ok: false, codigo: "LIMITE", tentarEmSeg: 3600 });
    expect(f.urls).toHaveLength(LIMITES.djenPorMinuto);
  });

  it("pedidos iguais ao mesmo tempo viram uma consulta", async () => {
    const f = fonte([pub()]);
    await Promise.all([1, 2, 3].map(() => consultarProcesso(A, anonimo, { http: f.http, agora })));
    expect(f.urls).toHaveLength(1);
  });
});

describe("LegalOS Busca — OAB e decisões", () => {
  it("agrupa por processo, pega o nome só desta OAB e não guarda teor", async () => {
    const f = fonte([pub(advogado), pub({ id: 2, data_disponibilizacao: "2026-12-28", ...advogado }), pub({ id: 3, numero_processo: B, ...advogado })]);
    const r = await consultarOab({ uf: "ba", numero: "12345" }, anonimo, { http: f.http, agora });
    if (!r.ok) throw new Error(r.mensagem);
    expect(r.dados).toMatchObject({ uf: "BA", oab: "12345", advogadoNome: "Advogada de Teste", desde: "2026-11-29" });
    expect(r.dados.processos.map((p) => [p.digitos, p.publicacoes, p.ultimaData])).toEqual([[A, 2, "2026-12-28"], [B, 1, "2026-12-20"]]);
    expect(JSON.stringify([...banco.cache.values()])).not.toContain("parte intimada");
    expect(await consultarOab({ uf: "XX", numero: "1" }, anonimo)).toMatchObject({ codigo: "ENTRADA_INVALIDA" });
  });

  it("se nenhuma publicação cita a OAB pedida, não mostra nada", async () => {
    expect(await consultarOab({ uf: "SP", numero: "999" }, anonimo, { http: fonte([pub(advogado)]).http, agora })).toMatchObject({ ok: false, codigo: "FONTE_INDISPONIVEL" });
  });

  it("avisa quando leu só parte", async () => {
    const f = fonte([pub(advogado)], 200, 900);
    const r = await consultarOab({ uf: "BA", numero: "12345" }, anonimo, { http: f.http, agora });
    expect(r.ok && r.dados.parcial).toBe(true);
    expect(f.urls.length).toBeLessThanOrEqual(LIMITES.paginasOab);
  });

  it("decisões: tema fechado, só decisões, trecho curto sem CPF e teor só com conta", async () => {
    const longo = `<p>Relat&oacute;rio do caso.</p><p>Ante o exposto, julgo procedente o pedido do autor, CPF 123.456.789-09. ${"Fundamento. ".repeat(60)}</p>`;
    const f = fonte([pub({ id: 1, texto: longo, tipoDocumento: "Sentença" }), pub({ id: 2 })]);
    expect(await buscarDecisoes({ tema: "joao-da-silva" }, anonimo, { http: f.http })).toMatchObject({ codigo: "ENTRADA_INVALIDA" });
    expect(await buscarDecisoes({ tema: "usucapiao", tribunal: "XPTO" }, anonimo, { http: f.http })).toMatchObject({ codigo: "ENTRADA_INVALIDA" });
    const r = await buscarDecisoes({ tema: "usucapiao", tribunal: "TJSP" }, anonimo, { http: f.http, agora });
    if (!r.ok) throw new Error(r.mensagem);
    expect(f.urls).toHaveLength(1);
    expect(f.urls[0]).toContain("siglaTribunal=TJSP");
    const [d, ...resto] = r.dados.decisoes;
    expect(resto).toHaveLength(0);
    expect(d).toMatchObject({ resultado: "procedente", teor: null, temTeor: true, processoDigitos: A });
    expect(d!.trecho!.length).toBeLessThanOrEqual(LIMITES.trecho);
    expect(d!.trecho).toMatch(/^…Ante o exposto.*\[CPF\]/);
  });

  it("limpa HTML e entidades", () => {
    expect(textoLimpo("<p>A&ccedil;&atilde;o &amp; fim</p><br>2 < 3 &#167;")).toBe("Ação & fim\n\n2 < 3 §");
    expect(trechoDe("")).toBeNull();
  });
});

describe("LegalOS Busca — segurança", () => {
  it("IP do limite: vale o que o proxy escreveu e IPv6 conta por /64", () => {
    const ip = (xff: string) => chaveIp(new Headers({ "x-forwarded-for": xff }));
    expect(ip("9.9.9.9, 1.2.3.4")).toBe("1.2.3.4");
    expect(ip("2804:14c:1:2:aaaa::1")).toBe(ip("2804:014c:0001:0002::beef"));
    expect(ip("2804:14c:1:3::1")).not.toBe(ip("2804:14c:1:2::1"));
    expect(chaveIp(new Headers())).toBe("local");
  });

  it("oculta CPF e CNPJ em outras grafias e reconhece segredo sem acento", () => {
    for (const t of ["123.456.789 - 09", "123. 456. 789-09", "123.456.789&ndash;09", "<b>123.456</b>.789-09", "CPF 123 456 789 09", "123.4\u200b56.789-09"]) expect(textoLimpo(t)).not.toMatch(/789/);
    expect(textoLimpo("CNPJ 12.ABC.345/01DE-35")).toBe("CNPJ [CNPJ]");
    expect(emSegredo("SEGREDO  DE JUSTICA")).toBe(true);
    expect(emSegredo("Segredo de Justiça".normalize("NFD"))).toBe(true);
  });

  it("OAB: publicação de outro advogado não entra na lista", async () => {
    const outro = { destinatarioadvogados: [{ advogado: { nome: "Outro", numero_oab: "777", uf_oab: "SP" } }] };
    const r = await consultarOab({ uf: "BA", numero: "12345" }, anonimo, { http: fonte([pub(advogado), pub({ id: 2, numero_processo: B, ...outro })]).http, agora });
    expect(r.ok && r.dados.processos.map((p) => p.digitos)).toEqual([A]);
  });
});

describe("LegalOS Busca — remoção", () => {
  it("oculta processo, OAB e publicação mesmo com cache, e volta quando recusada", async () => {
    const f = fonte([pub(advogado), pub({ id: 2, numero_processo: B, ...advogado })]);
    const oab = () => consultarOab({ uf: "BA", numero: "12345" }, anonimo, { http: f.http, agora });
    const lista = async () => {
      const r = await oab();
      return r.ok ? r.dados.processos.map((p) => p.digitos) : r.codigo;
    };
    expect(await lista()).toEqual([A, B]);
    expect((await remover("processo", formatCnj(A))).ok).toBe(true);
    expect(await lista()).toEqual([B]);
    expect(await consultarProcesso(A, anonimo, { http: f.http, agora })).toMatchObject({ codigo: "REMOVIDO" });
    await remover("publicacao", "2");
    expect(await lista()).toEqual([]);
    await remover("oab", "ba 12.345");
    expect(await lista()).toBe("REMOVIDO");
    banco.remocoes.forEach((r) => (r.status = "recusada"));
    expect(await lista()).toEqual([A, B]);
    expect(f.urls).toHaveLength(1);
  });

  it("valida o pedido, limita por IP e funciona com a consulta desligada", async () => {
    banco.ligada = false;
    expect(await remover("oab", "123")).toMatchObject({ codigo: "ENTRADA_INVALIDA" });
    expect(await pedirRemocao({ tipo: "oab", alvo: "SP1", nome: "A B", email: "x", motivo: "motivo" }, anonimo)).toMatchObject({ codigo: "ENTRADA_INVALIDA" });
    for (let i = 0; i < LIMITES.remocoesPorIpPorHora; i++) expect((await remover("oab", "SP123456")).ok).toBe(true);
    expect(await remover("oab", "SP123456")).toMatchObject({ codigo: "LIMITE" });
    expect(banco.comandos.every((c) => c.includes("audience_"))).toBe(true);
  });
});
