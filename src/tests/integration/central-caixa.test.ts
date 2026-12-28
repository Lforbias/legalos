import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { todayYmd } from "@/lib/dates/ymd";
import { centralCaptureAlerts, centralScoreboard, closeCentralNotices, djenPublicationDate, exportCentralRows, listCentral, parseCentralQuery, reopenCentralNotice } from "@/server/services/central-judicial.service";
import { getIndicators } from "@/server/services/insights.service";
import { makeOrgWithOwner } from "./helpers";

const today = todayYmd("America/Sao_Paulo");
let seq = 0;
async function notice(orgId: string, over: Record<string, unknown> = {}) {
  seq++;
  return db.courtNotice.create({
    data: { organizationId: orgId, source: "IMPORTED", sourceSystem: "djen", originKind: "DJEN_PUBLICATION", title: `Intimação ${seq}`, content: `Texto da publicação ${seq}`, contentHash: `h-${orgId}-${seq}`, caseNumber: `${String(seq).padStart(7, "0")}-11.2026.8.26.0100`, courtCode: "TJSP", publishedAt: new Date(`${today}T00:00:00Z`), receivedAt: new Date(`${today}T00:00:00Z`), ...over },
  });
}

describe("Central Judicial: caixa de publicações (placar, filtros, concluir, descartar)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  beforeAll(async () => {
    A = await makeOrgWithOwner("caixa-A");
    B = await makeOrgWithOwner("caixa-B");
  });

  it("lê os filtros da URL sem aceitar valores fora da lista", () => {
    expect(parseCentralQuery({})).toEqual({ status: "pendente", pagina: 1 });
    expect(parseCentralQuery({ status: "xpto", tipo: "diario", vinculada: "talvez", tribunal: "trt2; drop", de: "2026-13-40", ate: "2026-12-09", pagina: "-3" })).toEqual({ status: "pendente", tipo: "diario", ate: "2026-12-09", pagina: 1 });
    expect(parseCentralQuery({ status: "descartada", tribunal: "TRT2", q: "  1001473  " })).toMatchObject({ status: "descartada", tribunal: "TRT2", q: "1001473" });
  });

  it("cartão 'Publicações distribuídas' do painel Jurídico bate com a lista filtrada", async () => {
    const C = await makeOrgWithOwner("caixa-C");
    await notice(C.org.id, { status: "DISTRIBUTED", assigneeId: C.owner.id });
    await notice(C.org.id, { status: "DISTRIBUTED", assigneeId: C.owner.id, sourceSystem: "pje", originKind: "PRIVATE_COMMUNICATION" });
    await notice(C.org.id, { status: "DISTRIBUTED" });
    await notice(C.org.id, { status: "DISTRIBUTED", assigneeId: C.owner.id, sourceSystem: "manual", originKind: null }); // fora da Central
    await notice(C.org.id, { status: "NEW" });
    await notice(C.org.id, { status: "PROCESSED", assigneeId: C.owner.id });
    const ind = await getIndicators(C.ctx);
    expect(parseCentralQuery({ status: "distribuida", atribuida: "eu" })).toMatchObject({ status: "distribuida", atribuida: "eu" });
    expect(ind.mine.notices).toBe(2);
    expect((await listCentral(C.ctx, parseCentralQuery({ status: "distribuida", atribuida: "eu" }))).total).toBe(ind.mine.notices);
    expect(ind.office.notices).toBe(3);
    expect((await listCentral(C.ctx, parseCentralQuery({ status: "distribuida" }))).total).toBe(ind.office.notices);
  });

  it("data de publicação do DJEN é o dia útil seguinte à disponibilização", () => {
    expect(djenPublicationDate("2026-12-08")).toBe("2026-12-09"); // ter → qua
    expect(djenPublicationDate("2026-12-11")).toBe("2026-12-14"); // sex → seg
    expect(djenPublicationDate("2026-12-24")).toBe("2026-12-28"); // qui → (25 feriado, fim de semana) seg
  });

  it("filtra por status, tipo, tribunal, texto e vínculo; outro escritório não vê", async () => {
    const a1 = await notice(A.org.id);
    await notice(A.org.id, { sourceSystem: "pje", originKind: "PRIVATE_COMMUNICATION", courtCode: "TRT2", content: "Intimação do painel" });
    await notice(A.org.id, { sourceSystem: "astrea", originKind: null, courtCode: "TJSP" });
    await notice(A.org.id, { sourceSystem: "manual", originKind: null }); // fora da Central
    await notice(B.org.id);

    expect((await listCentral(A.ctx, parseCentralQuery({}))).total).toBe(3);
    expect((await listCentral(A.ctx, parseCentralQuery({ tipo: "intimacao" }))).items.map((i) => i.courtCode)).toEqual(["TRT2"]);
    expect((await listCentral(A.ctx, parseCentralQuery({ tipo: "diario" }))).total).toBe(2);
    expect((await listCentral(A.ctx, parseCentralQuery({ tribunal: "TRT2" }))).total).toBe(1);
    expect((await listCentral(A.ctx, parseCentralQuery({ q: "painel" }))).total).toBe(1);
    expect((await listCentral(A.ctx, parseCentralQuery({ vinculada: "sim" }))).total).toBe(0);
    const first = (await listCentral(A.ctx, parseCentralQuery({}))).items.find((i) => i.id === a1.id)!;
    expect(first).toMatchObject({ tipo: "diario", divulgadoEm: today, publicadoEm: djenPublicationDate(today) });
    expect((await listCentral(B.ctx, parseCentralQuery({}))).total).toBe(1);
  });

  it("concluir e descartar (em lote) mudam o placar; reabrir volta para não tratadas", async () => {
    const before = await centralScoreboard(A.ctx);
    expect(before.pendingTotal).toBe(3);
    const [id0, id1, id2] = (await listCentral(A.ctx, parseCentralQuery({}))).items.map((i) => i.id) as [string, string, string];
    expect(await closeCentralNotices(A.ctx, [id0], "tratar")).toBe(1);
    expect(await closeCentralNotices(A.ctx, [id1, id2, id0], "descartar", "homônimo")).toBe(2);
    const after = await centralScoreboard(A.ctx);
    expect(after).toMatchObject({ pendingTotal: 0, processedToday: 1, discardedToday: 2 });
    expect(after.week.at(-1)).toMatchObject({ received: 3, pending: 0 });
    const discarded = await listCentral(A.ctx, parseCentralQuery({ status: "descartada" }));
    expect(discarded.items.every((i) => i.discardReason === "homônimo")).toBe(true);
    await expect(closeCentralNotices(A.ctx, [id0], "tratar")).rejects.toThrow(/já foi encerrada/);

    await reopenCentralNotice(A.ctx, id1);
    expect((await centralScoreboard(A.ctx)).pendingTotal).toBe(1);
  });

  it("não deixa encerrar publicação de outro escritório", async () => {
    const other = (await listCentral(B.ctx, parseCentralQuery({}))).items[0]!;
    await expect(closeCentralNotices(A.ctx, [other.id], "descartar")).rejects.toThrow(/não encontrada/);
    expect((await db.courtNotice.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("NEW");
  });

  it("alerta quando não há OAB monitorada no DJEN", async () => {
    const alerts = await centralCaptureAlerts(A.ctx);
    expect(alerts.map((a) => a.title)).toContain("Nenhuma OAB monitorada no DJEN");
  });

  it("planilha respeita os filtros da tela", async () => {
    const t = await exportCentralRows(A.ctx, parseCentralQuery({ status: "todas" }));
    expect(t.headers[0]).toBe("Divulgado em");
    expect(t.rows).toHaveLength(3);
  });
});
