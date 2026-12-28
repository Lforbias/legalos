import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { ESAJ_TARGET, runEsajAll } from "@/server/robots/esaj-sync";
import { createCase } from "@/server/services/case.service";
import { fakeEsaj, type SampleMov } from "../fixtures/esaj-samples";
import { makeOrgWithOwner } from "./helpers";

const caseBase = { number: "", legacyNumber: "", title: "Caso", area: "", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };
const tjsp = (seq: string) => `${seq}-${computeCnjCheck({ sequence: seq, year: "2024", segment: "8", court: "26", origin: "0009" })}.2024.8.26.0009`;
const hist = (n: number): SampleMov[] => Array.from({ length: n }, (_, i) => ({ date: "10/07/2024", title: `Andamento ${n - i}`, complement: `Detalhe ${n - i}` }));

describe("e-SAJ: andamentos do TJSP pela consulta pública", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  const N = tjsp("7770001");
  const S = tjsp("7770002");
  const P = tjsp("7770003");
  const ids = { a: "", b: "", s: "", p: "" };
  const mine = () => [A.org.id, B.org.id];
  const state = async (caseId: string) => (await db.$queryRaw<{ state: Record<string, unknown> }[]>`SELECT state FROM eproc_case_sync_states WHERE case_id = ${caseId}::uuid AND target = ${ESAJ_TARGET}`)[0]?.state;

  beforeAll(async () => {
    A = await makeOrgWithOwner("esaj-A");
    B = await makeOrgWithOwner("esaj-B");
    ids.a = (await createCase(A.ctx, { ...caseBase, number: N })).id;
    ids.b = (await createCase(B.ctx, { ...caseBase, number: N })).id;
    ids.s = (await createCase(A.ctx, { ...caseBase, number: S })).id;
    ids.p = (await createCase(A.ctx, { ...caseBase, number: P })).id;
    await db.case.update({ where: { id: ids.p }, data: { courtSystem: "pje" } });
  });

  afterAll(async () => {
    await db.$executeRaw`DELETE FROM eproc_case_sync_states WHERE organization_id = ANY(${mine()}::uuid[])`;
  });

  it("mesmo processo em dois escritórios: uma consulta, os dois recebem; segredo e PJe ficam de fora", async () => {
    const fake = fakeEsaj({ [N]: { codigo: "C-N", movs: hist(12) }, [S]: { codigo: "C-S", movs: [], secret: true }, [P]: { codigo: "C-P", movs: hist(3) } });
    const r = await runEsajAll({ http: fake.http, pauseMs: 0 });
    expect(r.blocked).toBe(false);
    expect(fake.calls.filter((u) => u.includes("search.do") && u.includes(encodeURIComponent(N))).length).toBe(1);
    expect(fake.calls.some((u) => u.includes(encodeURIComponent(P)))).toBe(false);
    for (const [org, id] of [[A, ids.a], [B, ids.b]] as const) {
      const ev = await db.caseEvent.findMany({ where: { organizationId: org.org.id, caseId: id, kind: "COURT_MOVEMENT" }, orderBy: { title: "asc" } });
      expect(ev).toHaveLength(12);
      expect(ev.every((e) => e.externalKey?.startsWith("court:TJSP:ESAJ:h:"))).toBe(true);
      expect(ev.find((e) => e.title === "Andamento 12")?.description).toBe("Detalhe 12");
      const c = await db.case.findUniqueOrThrow({ where: { id } });
      expect(c).toMatchObject({ court: "TJSP", courtSystem: null });
      expect(c.courtUnit).toMatch(/3ª Vara Cível/);
      expect(await state(id)).toMatchObject({ lastStatus: "OK", codigo: "C-N", claimedAt: null });
    }
    const sync = await db.courtSync.findFirstOrThrow({ where: { caseId: ids.a } });
    expect(sync).toMatchObject({ source: "TJSP:ESAJ", eventsCoverage: "complete", documentsCoverage: "unknown" });
    const s = await state(ids.s);
    expect(s).toMatchObject({ lastStatus: "SECRET" });
    expect(new Date(String(s?.skipUntil)).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    expect(await db.caseEvent.count({ where: { caseId: ids.s, kind: "COURT_MOVEMENT" } })).toBe(0);
  });

  it("antes do intervalo não consulta; depois, só lê o que é novo", async () => {
    const quiet = fakeEsaj({ [N]: { codigo: "C-N", movs: hist(12) } });
    await runEsajAll({ http: quiet.http, pauseMs: 0, dueBefore: new Date(Date.now() - 60_000) });
    expect(quiet.calls.some((u) => u.includes(encodeURIComponent(N)))).toBe(false);

    const fake = fakeEsaj({ [N]: { codigo: "C-N", movs: hist(13) } });
    const r = await runEsajAll({ http: fake.http, pauseMs: 0, dueBefore: new Date(Date.now() + 60_000) });
    expect(fake.calls.filter((u) => u.includes("processo.codigo=C-N"))).toHaveLength(1);
    expect(r.newEvents).toBeGreaterThanOrEqual(2);
    for (const id of [ids.a, ids.b]) expect(await db.caseEvent.count({ where: { caseId: id, kind: "COURT_MOVEMENT" } })).toBe(13);
    // segredo não volta antes do prazo
    expect(fake.calls.some((u) => u.includes(encodeURIComponent(S)))).toBe(false);
  });

  it("tribunal recusando: para a rodada e não marca como lido", async () => {
    const before = await state(ids.a);
    const fake = fakeEsaj({}, { status: 429 });
    const r = await runEsajAll({ http: fake.http, pauseMs: 0, dueBefore: new Date(Date.now() + 60_000) });
    expect(r.blocked).toBe(true);
    expect(fake.calls.length).toBe(1);
    const after = await state(ids.a);
    expect(after?.lastSyncAt).toBe(before?.lastSyncAt);
    expect(after?.claimedAt ?? null).toBeNull();
  });

  it("depois do bloqueio, o processo espera e não fica travando a fila", async () => {
    const waiting = async () => (await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM eproc_case_sync_states WHERE organization_id = ANY(${mine()}::uuid[]) AND target = ${ESAJ_TARGET} AND (state->>'failureCount')::int = 1 AND (state->>'skipUntil')::timestamptz > now()`)[0]!.n;
    expect(await waiting()).toBeGreaterThan(0);
    const fake = fakeEsaj({}, { status: 429 });
    await runEsajAll({ http: fake.http, pauseMs: 0, dueBefore: new Date(Date.now() + 60_000) });
    // a rodada seguinte tenta outro processo (ou nenhum), nunca o mesmo que acabou de ser recusado
    expect(fake.calls.length).toBeLessThanOrEqual(1);
  });
});
