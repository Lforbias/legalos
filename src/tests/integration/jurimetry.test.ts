import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { courtJurimetry, outcomeOf } from "@/server/services/jurimetry.service";
import { djenItem, djenPage } from "../fixtures/djen-samples";
import { makeOrgWithOwner } from "./helpers";

describe("jurimetria do juízo (DJEN simulado)", () => {
  it("reconhece o dispositivo", () => {
    expect(outcomeOf("Ante o exposto, JULGO PROCEDENTES os pedidos")).toBe("procedente");
    expect(outcomeOf("julgo parcialmente procedentes os pedidos")).toBe("parcial");
    expect(outcomeOf("JULGO IMPROCEDENTES os pedidos formulados")).toBe("improcedente");
    expect(outcomeOf("Homologo o acordo celebrado")).toBe("acordo");
    expect(outcomeOf("Intime-se a parte para manifestação")).toBeNull();
  });

  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let caseId: string;
  beforeAll(async () => {
    A = await makeOrgWithOwner("jurim");
    const c = await db.case.create({ data: { organizationId: A.org.id, title: "Maria x Empresa", number: "1000999-43.2026.5.02.0001", courtUnit: "1ª Vara do Trabalho de Teste", createdById: A.ctx.userId } });
    caseId = c.id;
  });

  it("filtra pela vara, conta, calcula favorável pelo lado do cliente e guarda em cache", async () => {
    const urls: string[] = [];
    const items = [
      ...[1, 2, 3, 4].map((i) => djenItem({ id: 1000 + i, siglaTribunal: "TRT2", texto: "Ante o exposto, JULGO PROCEDENTES os pedidos de horas extras." })),
      djenItem({ id: 1005, siglaTribunal: "TRT2", texto: "JULGO IMPROCEDENTES os pedidos de horas extras." }),
      djenItem({ id: 1006, siglaTribunal: "TRT2", nomeOrgao: "2ª Vara do Trabalho de Outra", texto: "JULGO IMPROCEDENTES os pedidos." }),
      djenItem({ id: 1007, siglaTribunal: "TRT2", texto: "Intime-se para manifestação." }),
    ];
    const http = async (url: string) => { urls.push(url); return { status: 200, body: urls.length === 1 ? djenPage(items) : djenPage([]) }; };
    const r = await courtJurimetry(A.ctx, caseId, "horas extras", { http });
    expect(urls[0]).toMatch(/siglaTribunal=TRT2/);
    expect(urls[0]).toMatch(/texto=horas\+extras/);
    expect(r.matched).toBe(5);
    expect(r.favorableRate).toBeCloseTo(0.8);
    const again = await courtJurimetry(A.ctx, caseId, "Horas  Extras", { http: async () => { throw new Error("não deveria consultar"); } });
    expect(again.matched).toBe(5);
  });
});
