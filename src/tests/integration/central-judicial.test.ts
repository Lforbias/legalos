import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import type { KzPainelRow } from "@/lib/robots/pje/kz-api";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { inboxPjeNotices } from "@/server/robots/pje-kz-sync";
import { createCase } from "@/server/services/case.service";
import { createMonitor, runDjenAll, sharedDjenHttp } from "@/server/services/djen.service";
import { countCentralNotices, listPublicDjenNotices } from "@/server/services/public-judicial.service";
import { djenItem, djenPage } from "../fixtures/djen-samples";
import { makeOrgWithOwner } from "./helpers";

const caseBase = { number: "", legacyNumber: "", title: "Caso", area: "", court: "TRT15", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };
const cnjOf = (seq: string) => `${seq}-${computeCnjCheck({ sequence: seq, year: "2025", segment: "5", court: "15", origin: "0001" })}.2025.5.15.0001`;
const row = (seq: string, exp: number, over: Partial<KzPainelRow> = {}): KzPainelRow => ({
  id: exp, numeroProcesso: cnjOf(seq).replace(/\D/g, ""), classeJudicial: "ATOrd", descricaoOrgaoJulgador: "1ª Vara do Trabalho de Campinas",
  idProcessoParteExpediente: exp, dataCriacaoExpediente: "2026-12-01T10:00:00", dataPrazoLegalParte: "2026-12-12T23:59:59", dataCienciaParte: null, prazoVencido: false, pendenteResposta: true, ...over,
});

describe("Central Judicial: caixa única (PJe + DJEN) e DJEN automático por OAB", () => {
  let C: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let D: Awaited<ReturnType<typeof makeOrgWithOwner>>;

  beforeAll(async () => {
    C = await makeOrgWithOwner("central-C");
    D = await makeOrgWithOwner("central-D");
  });

  it("intimações do painel do PJe entram na Central, com ou sem processo cadastrado, sem duplicar", async () => {
    const kase = await createCase(C.ctx, { ...caseBase, number: cnjOf("0001111") });
    const rows = [row("0001111", 9001), row("0002222", 9002, { dataCienciaParte: "2026-12-02T09:00:00" }), { ...row("0003333", 0), idProcessoParteExpediente: null }];
    expect(await inboxPjeNotices({ ctx: C.ctx, target: "trt15-1g", courtCode: "TRT15", rows })).toBe(2);
    expect(await inboxPjeNotices({ ctx: C.ctx, target: "trt15-1g", courtCode: "TRT15", rows })).toBe(0);

    const { items } = await listPublicDjenNotices(C.ctx, 100, { source: "tribunais" });
    expect(items).toHaveLength(2);
    const linked = items.find((i) => i.caseNumber === cnjOf("0001111"))!;
    expect(linked.case?.id).toBe(kase.id);
    expect(linked).toMatchObject({ sourceSystem: "pje", courtCode: "TRT15", kind: "INTIMACAO" });
    expect(linked.content).toMatch(/Prazo até 12\/12\/2026/);
    expect(linked.content).toMatch(/não abre o documento/);
    expect(items.find((i) => i.caseNumber === cnjOf("0002222"))!.case).toBeNull();
    expect((await listPublicDjenNotices(C.ctx, 100, { source: "djen" })).items).toHaveLength(0);
    expect(await countCentralNotices(C.ctx)).toMatchObject({ pending: 2, tribunais: 2, djen: 0 });
    // outro escritório não vê
    expect((await listPublicDjenNotices(D.ctx, 100, { source: "tribunais" })).items).toHaveLength(0);
  });

  it("tratada sai de Pendentes, mas continua em Todas", async () => {
    const n = await db.courtNotice.findFirstOrThrow({ where: { organizationId: C.org.id, sourceSystem: "pje" } });
    await db.courtNotice.update({ where: { id: n.id }, data: { status: "PROCESSED" } });
    expect((await listPublicDjenNotices(C.ctx, 100, { pendingOnly: true })).items.map((i) => i.id)).not.toContain(n.id);
    expect((await listPublicDjenNotices(C.ctx, 100, {})).items.map((i) => i.id)).toContain(n.id);
  });

  it("a mesma OAB em dois escritórios é consultada uma vez só; os dois recebem", async () => {
    await createMonitor(C.ctx, { label: "Dra. Comum", oabNumber: "777001", oabUf: "SP" });
    await createMonitor(D.ctx, { label: "Dra. Comum", oabNumber: "777001", oabUf: "SP" });
    const calls = new Map<string, number>();
    const http = async (url: string) => {
      if (url.includes("777001")) calls.set(url, (calls.get(url) ?? 0) + 1);
      return { status: 200, body: djenPage(url.includes("777001") ? [djenItem({ id: 777_001 })] : []) };
    };
    await runDjenAll({ http, pauseMs: 0 });
    expect(calls.size).toBeGreaterThan(0);
    expect([...calls.values()].every((n) => n === 1)).toBe(true);
    for (const o of [C, D]) expect(await db.courtNotice.count({ where: { organizationId: o.org.id, sourceSystem: "djen", officialId: "777001" } })).toBe(1);
    expect((await countCentralNotices(D.ctx)).djen).toBe(1);
  });

  it("agendador do worker: só roda quem venceu o intervalo", async () => {
    let hits = 0;
    const http = async (url: string) => { if (url.includes("777001")) hits++; return { status: 200, body: djenPage([]) }; };
    const r = await runDjenAll({ http, pauseMs: 0, dueBefore: new Date(Date.now() - 29 * 60_000) });
    expect(hits).toBe(0);
    expect(r.total).toBe(0);
  });

  it("cache compartilhado não guarda resposta de erro", async () => {
    let n = 0;
    const shared = sharedDjenHttp(async () => ({ status: n++ === 0 ? 429 : 200, body: "" }));
    expect((await shared("u")).status).toBe(429);
    expect((await shared("u")).status).toBe(200);
    expect((await shared("u")).status).toBe(200);
    expect(n).toBe(2);
  });
});
