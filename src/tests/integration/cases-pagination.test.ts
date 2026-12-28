import { describe, it, expect } from "vitest";
import { makeOrgWithOwner } from "./helpers";
import { db } from "@/lib/db/client";
import { listCases } from "@/server/services/case.service";

describe("Lista de processos: paginação", () => {
  it("conta com os mesmos filtros, pagina sem repetir itens e trata página fora do intervalo", async () => {
    const a = await makeOrgWithOwner("pagina");
    const now = Date.now();
    await db.case.createMany({
      data: Array.from({ length: 45 }, (_, i) => ({
        organizationId: a.org.id,
        title: `${i % 3 === 0 ? "Alfa" : "Beta"} ${String(i).padStart(2, "0")}`,
        status: i < 40 ? ("ACTIVE" as const) : ("CLOSED" as const),
        updatedAt: new Date(now - i * 60_000),
      })),
    });

    const p1 = await listCases(a.ctx, { page: 1 });
    expect(p1).toMatchObject({ total: 45, page: 1, pages: 3, pageSize: 20 });
    expect(p1.items).toHaveLength(20);
    const p3 = await listCases(a.ctx, { page: 3 });
    expect(p3.items).toHaveLength(5);
    const all = [...p1.items, ...(await listCases(a.ctx, { page: 2 })).items, ...p3.items].map((c) => c.id);
    expect(new Set(all).size).toBe(45);

    // tamanho de página: só os valores permitidos; outro valor volta ao padrão
    expect((await listCases(a.ctx, { pageSize: 10 })).pages).toBe(5);
    expect((await listCases(a.ctx, { pageSize: 10, page: 5 })).items).toHaveLength(5);
    expect((await listCases(a.ctx, { pageSize: 7 })).pageSize).toBe(20);

    // filtros e busca: total e páginas acompanham o filtro
    const active = await listCases(a.ctx, { status: "ACTIVE", pageSize: 10 });
    expect(active).toMatchObject({ total: 40, pages: 4 });
    const alfa = await listCases(a.ctx, { q: "alfa", pageSize: 10 });
    expect(alfa).toMatchObject({ total: 15, pages: 2 });
    expect((await listCases(a.ctx, { q: "alfa", pageSize: 10, page: 2 })).items).toHaveLength(5);

    // fora do intervalo: cai na última página, nunca vazia
    const far = await listCases(a.ctx, { q: "alfa", pageSize: 10, page: 99 });
    expect(far.page).toBe(2);
    expect(far.items).toHaveLength(5);
    // página inválida vira a primeira
    expect((await listCases(a.ctx, { page: -3 })).page).toBe(1);
    expect((await listCases(a.ctx, { page: Number.NaN })).page).toBe(1);

    // sem resultados: página 1 de 1, lista vazia
    expect(await listCases(a.ctx, { q: "nada-aqui", page: 4 })).toMatchObject({ total: 0, page: 1, pages: 1, items: [] });

    // outro escritório não entra na contagem
    const b = await makeOrgWithOwner("pagina-b");
    expect((await listCases(b.ctx)).total).toBe(0);
  });
});
