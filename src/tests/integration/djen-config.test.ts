import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { createMonitor, listMonitors, passesTermFilter, syncDjen, updateMonitorSettings } from "@/server/services/djen.service";
import { listCentral, parseCentralQuery } from "@/server/services/central-judicial.service";
import { djenItem, djenPage } from "../fixtures/djen-samples";
import { addMember, makeOrgWithOwner } from "./helpers";

describe("configuração do monitoramento (nome, CPF, abrangência, homônimos, destinatários, duplicadas) — DJEN SIMULADO", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;

  beforeAll(async () => {
    A = await makeOrgWithOwner("djen-cfg");
    lawyer = await addMember(A.org.id, "LAWYER", "djen-cfg-law");
  });

  it("cadastra por nome e por CPF/CNPJ, valida e impede repetição", async () => {
    await expect(createMonitor(A.ctx, { kind: "NAME", label: "Fulano", term: "Fulano", personType: "PF" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createMonitor(A.ctx, { kind: "DOCUMENT", label: "Doc", term: "123.456.789-00" })).rejects.toBeInstanceOf(ValidationError);
    await createMonitor(A.ctx, { kind: "NAME", label: "Cliente", term: "  maria   aparecida souza ", personType: "PF" });
    await expect(createMonitor(A.ctx, { kind: "NAME", label: "De novo", term: "MARIA APARECIDA SOUZA", personType: "PF" })).rejects.toBeInstanceOf(ValidationError);
    await createMonitor(A.ctx, { kind: "DOCUMENT", label: "Empresa", term: "11222333000181" });
    const rows = await listMonitors(A.ctx);
    expect(rows.find((m) => m.kind === "NAME")).toMatchObject({ searchTerm: "MARIA APARECIDA SOUZA", personType: "PF", oabNumber: null });
    expect(rows.find((m) => m.kind === "DOCUMENT")).toMatchObject({ searchTerm: "11.222.333/0001-81", personType: "PJ" });
  });

  it("filtro contra homônimos ignora acento e caixa", () => {
    expect(passesTermFilter("Intimação de MARIA APARECIDA SOUZA, residente em São Paulo", ["sao paulo"], [])).toBe(true);
    expect(passesTermFilter("Intimação de MARIA APARECIDA SOUZA, residente em Campinas", ["são paulo"], [])).toBe(false);
    expect(passesTermFilter("MARIA APARECIDA SOUZA e JOSÉ", [], ["josé"])).toBe(false);
  });

  it("busca por texto, aplica abrangência e filtros, avisa os destinatários e descarta duplicadas", async () => {
    const m = (await listMonitors(A.ctx)).find((x) => x.kind === "NAME")!;
    await expect(updateMonitorSettings(A.ctx, m.id, { courts: [], requireTerms: [], excludeTerms: [], recipientIds: ["00000000-0000-4000-8000-000000000000"], autoDiscardDuplicates: false })).rejects.toBeInstanceOf(ValidationError);
    await updateMonitorSettings(A.ctx, m.id, { courts: ["tjsp", "trt2", "inválido!"], requireTerms: ["Paulo"], excludeTerms: ["Campinas"], recipientIds: [lawyer.ctx.userId], autoDiscardDuplicates: true });
    expect((await listMonitors(A.ctx)).find((x) => x.id === m.id)).toMatchObject({ courts: ["TJSP", "TRT2"], requireTerms: ["Paulo"], excludeTerms: ["Campinas"], autoDiscardDuplicates: true });

    const same = "Intimação de MARIA APARECIDA SOUZA, residente em São Paulo, para pagar as custas.";
    const CNJ = "0001234-03.2026.8.26.0100";
    const items = [
      djenItem({ id: 7101, siglaTribunal: "TJSP", texto: same, numero_processo: CNJ }),
      djenItem({ id: 7102, siglaTribunal: "TJSP", texto: same, numero_processo: CNJ }), // duplicada (mesmo processo, data e teor)
      djenItem({ id: 7103, siglaTribunal: "TJMG", texto: "MARIA APARECIDA SOUZA, São Paulo." }), // fora da abrangência
      djenItem({ id: 7104, siglaTribunal: "TRT2", texto: "MARIA APARECIDA SOUZA, de Campinas." }), // homônimo excluído
      djenItem({ id: 7105, siglaTribunal: "TRT2", texto: "MARIA APARECIDA SOUZA, reclamante, São Paulo, audiência." }),
    ];
    const urls: string[] = [];
    const r = await syncDjen(A.ctx, m.id, { http: async (u) => (urls.push(u), { status: 200, body: djenPage(items) }), pauseMs: 0 });
    const q = new URL(urls[0]!).searchParams;
    expect(q.get("texto")).toBe("MARIA APARECIDA SOUZA");
    expect(q.get("numeroOab")).toBeNull();
    expect(q.get("siglaTribunal")).toBeNull(); // dois tribunais: filtro feito aqui
    expect(r).toMatchObject({ imported: 3, filtered: 2 });

    const notices = await db.courtNotice.findMany({ where: { organizationId: A.org.id, monitorId: m.id }, orderBy: { externalKey: "asc" }, select: { status: true, content: true } });
    expect(notices).toHaveLength(3);
    expect(notices.filter((n) => n.status === "DISCARDED")).toHaveLength(1);
    expect(notices[0]!.content).toContain("monitoramento do nome MARIA APARECIDA SOUZA");

    const avisos = await db.notification.findMany({ where: { organizationId: A.org.id, userId: lawyer.ctx.userId, kind: "djen.new" } });
    expect(avisos).toHaveLength(1);
    expect(avisos[0]!.title).toContain("2 publicação(ões)");

    const list = await listCentral(A.ctx, parseCentralQuery({ status: "todas" }));
    expect(list.items.find((i) => i.nomePesquisado === "MARIA APARECIDA SOUZA")).toBeTruthy();
  });

  it("um tribunal só vai como filtro da própria consulta", async () => {
    const m = (await listMonitors(A.ctx)).find((x) => x.kind === "DOCUMENT")!;
    await updateMonitorSettings(A.ctx, m.id, { courts: ["TRF3"], requireTerms: [], excludeTerms: [], recipientIds: [], autoDiscardDuplicates: false });
    const urls: string[] = [];
    await syncDjen(A.ctx, m.id, { http: async (u) => (urls.push(u), { status: 200, body: djenPage([]) }), pauseMs: 0 });
    const q = new URL(urls[0]!).searchParams;
    expect(q.get("siglaTribunal")).toBe("TRF3");
    expect(q.get("texto")).toBe("11.222.333/0001-81");
  });
});
