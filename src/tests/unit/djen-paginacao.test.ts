import { describe, expect, it } from "vitest";
import { createDjenAdapter } from "@/lib/djen/adapter";
import { fetchDjen, fetchDjenPage, parseDjenItem } from "@/lib/djen/client";
import { djenItem, djenPage } from "../fixtures/djen-samples";

const q = { numeroOab: "1", ufOab: "BA", inicio: "2026-10-01", fim: "2026-10-17" };

describe("DJEN — paginação, itens ilegíveis e 429", () => {
  it("continua quando a fonte entrega menos que o pedido, até atingir o total", async () => {
    let n = 0;
    const r = await fetchDjen(q, async () => ({ status: 200, body: djenPage([djenItem({ id: ++n })], 3) }), { pauseMs: 0 });
    expect(r.items.map((i) => i.id)).toEqual(["1", "2", "3"]);
  });
  it("para na página vazia mesmo sem atingir o total", async () => {
    let n = 0;
    const r = await fetchDjen(q, async () => ({ status: 200, body: djenPage(++n === 1 ? [djenItem()] : [], 9) }), { pauseMs: 0 });
    expect([n, r.rawCount]).toEqual([2, 1]);
  });
  it("devolve id e link do que não conseguiu ler", async () => {
    const page = await fetchDjenPage(q, 1, async () => ({ status: 200, body: djenPage([djenItem({ id: 5, texto: "" })]) }), { pauseMs: 0 });
    expect(page.skippedRefs).toEqual([{ id: "5", link: "https://exemplo.invalid/doc" }]);
  });
  it("cancelamento sem teor continua legível (serve para marcar a publicação)", () => {
    expect(parseDjenItem(djenItem({ texto: "", ativo: false }))).toMatchObject({ cancelada: true, texto: "" });
  });
  it("avisa que houve 429 para quem pagina ir mais devagar", async () => {
    let n = 0;
    const r = await createDjenAdapter(async () => (++n === 1 ? { status: 429, body: "" } : { status: 200, body: djenPage([]) }), { pauseMs: 0 }).listNotices({ oabNumber: "1", oabUf: "BA", from: "a", to: "b", page: 1, pageSize: 50 });
    expect(r).toMatchObject({ ok: true, throttled: true });
  });
});
