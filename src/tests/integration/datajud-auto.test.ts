import { beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/cron/datajud/route";
import { db } from "@/lib/db/client";
import { DatajudError, type DatajudResult } from "@/lib/datajud/client";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { createImportBatch, processBatchStep } from "@/server/services/case-import.service";
import { createCase, updateCase } from "@/server/services/case.service";
import { datajudCaseState, requestDatajudSync, runDatajudJob, runDatajudRoutine, setOrgDatajudEnabled } from "@/server/services/datajud.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const caseBase = { number: "", legacyNumber: "", title: "Caso", area: "", court: "TJSP", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };
const mkCnj = (seq: string) => {
  const p = { sequence: seq, year: "2024", segment: "8", court: "26", origin: "0001" };
  return `${seq}-${computeCnjCheck(p)}.2024.8.26.0001`;
};
const result = (over: Partial<DatajudResult> = {}): DatajudResult => ({
  alias: "tjsp", found: true, classe: "Procedimento Comum", orgaoJulgador: "1ª Vara", grau: "G1", assuntos: [], ajuizadoEm: null,
  movements: [{ code: 1, name: "Distribuição", at: new Date(Date.UTC(2024, 2, 1)), complements: [] }],
  instances: [{ grau: "G1", classe: "Procedimento Comum", orgaoJulgador: "1ª Vara", movements: 1 }], ...over,
});

describe("DataJud automático (banco de testes; CNJ simulado)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let n = 0;
  const make = (over: { title?: string; confidential?: boolean; status?: string } = {}, org = A) =>
    createCase(org.ctx, { ...caseBase, number: mkCnj(String(3_000_000 + ++n)), ...over } as Parameters<typeof createCase>[1]);
  const state = (caseId: string) => db.caseDatajudState.findUnique({ where: { caseId } });
  const routine = (fetcher: (cnj: string) => Promise<DatajudResult>, organizationId = A.org.id) => runDatajudRoutine({ fetcher, organizationId, concurrency: 1 });

  beforeAll(async () => {
    A = await makeOrgWithOwner("dja-A");
    B = await makeOrgWithOwner("dja-B");
  });

  it("consulta sozinha os elegíveis, o mais antigo primeiro, e não repete no mesmo dia", async () => {
    const velho = await make({ title: "Velho" });
    const nunca = await make({ title: "Nunca" });
    await db.case.update({ where: { id: velho.id }, data: { datajudSyncedAt: new Date("2020-01-01") } });
    const sigiloso = await make({ confidential: true });
    const encerrado = await make({ status: "CLOSED" });
    const seen: string[] = [];
    const nums = async (ids: string[]) => Promise.all(ids.map(async (id) => (await db.case.findUniqueOrThrow({ where: { id } })).number!));
    const r = await routine(async (cnj) => { seen.push(cnj); return result(); });
    expect(r).toMatchObject({ selected: 2, ok: 2, failed: 0 });
    expect(seen).toEqual(await nums([nunca.id, velho.id]));
    expect(await state(sigiloso.id)).toBeNull();
    expect(await state(encerrado.id)).toBeNull();
    expect((await routine(async () => result())).selected).toBe(0);
  });

  it("escritório com DataJud desligado fica de fora", async () => {
    const c = await make({}, B);
    await setOrgDatajudEnabled(B.ctx, false);
    expect((await routine(async () => result(), B.org.id)).selected).toBe(0);
    await setOrgDatajudEnabled(B.ctx, true);
    expect((await routine(async () => result(), B.org.id)).selected).toBe(1);
    expect(await state(c.id)).not.toBeNull();
  });

  it("falha fica registrada no processo, espera para tentar de novo e some quando dá certo", async () => {
    const c = await make();
    const boom = async () => { throw new DatajudError("O servidor do CNJ demorou demais para responder (HTTP 504).", "TIMEOUT", true); };
    expect(await routine(boom)).toMatchObject({ selected: 1, failed: 1 });
    const s = await datajudCaseState(A.ctx, c.id);
    expect(s).toMatchObject({ queued: false, running: false, syncedAt: null, error: expect.stringMatching(/HTTP 504/) });
    expect(s.nextAt!.getTime()).toBeGreaterThan(Date.now() + 20 * 60_000);
    expect((await routine(async () => result())).selected).toBe(0);
    await db.caseDatajudState.update({ where: { caseId: c.id }, data: { nextAt: new Date(0) } });
    expect((await routine(async () => result())).ok).toBe(1);
    expect(await datajudCaseState(A.ctx, c.id)).toMatchObject({ error: null, instances: [{ grau: "G1" }] });
  });

  it("parcial importa e avisa; consulta sem novidade não mexe na data de alteração do processo", async () => {
    const c = await make();
    expect((await routine(async () => result({ warning: "Só parte dos dados." }))).partial).toBe(1);
    expect((await datajudCaseState(A.ctx, c.id)).warning).toBe("Só parte dos dados.");
    expect(await db.caseEvent.count({ where: { caseId: c.id, kind: "DATAJUD_MOVEMENT" } })).toBe(1);
    const before = (await db.case.findUniqueOrThrow({ where: { id: c.id } })).updatedAt;
    await db.caseDatajudState.update({ where: { caseId: c.id }, data: { nextAt: new Date(0) } });
    await routine(async () => result());
    expect((await db.case.findUniqueOrThrow({ where: { id: c.id } })).updatedAt).toEqual(before);
  });

  it("pedido da tela enfileira sem consultar na hora, fura a fila e vale para encerrado; respeita permissão e escritório", async () => {
    const c = await make({ status: "CLOSED" });
    const fin = await addMember(A.org.id, "FINANCE", "dja-fin");
    await expect(requestDatajudSync(fin.ctx, c.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requestDatajudSync(B.ctx, c.id)).rejects.toBeInstanceOf(NotFoundError);
    await requestDatajudSync(A.ctx, c.id);
    expect(await datajudCaseState(A.ctx, c.id)).toMatchObject({ queued: true, syncedAt: null });
    expect((await routine(async () => result())).ok).toBe(1);
    expect(await datajudCaseState(A.ctx, c.id)).toMatchObject({ queued: false });
  });

  it("não roda duas consultas do mesmo processo; trava abandonada vence", async () => {
    const c = await make();
    await db.caseDatajudState.create({ data: { caseId: c.id, organizationId: A.org.id, startedAt: new Date() } });
    expect(await runDatajudJob(A.org.id, c.id, async () => result())).toBe("BUSY");
    await db.caseDatajudState.update({ where: { caseId: c.id }, data: { startedAt: new Date(Date.now() - 3_600_000) } });
    expect(await runDatajudJob(A.org.id, c.id, async () => result())).toBe("OK");
  });

  it("importação em lote não espera o CNJ: enfileira e o item é fechado quando a consulta termina", async () => {
    const batch = await createImportBatch(A.ctx, { numbers: mkCnj("3999999"), clientId: "", clientRole: "PLAINTIFF", datajud: true, autos: false, updateExisting: false });
    expect((await processBatchStep(A.ctx, batch.id)).remaining).toBe(0);
    const item = () => db.caseImportItem.findFirstOrThrow({ where: { batchId: batch.id } });
    expect((await item()).syncStatus).toBe("PARTIAL");
    await routine(async () => result());
    expect(await item()).toMatchObject({ syncStatus: "OK", syncMessage: "1 andamento(s) novo(s) de 1." });
  });

  it("corrigir o número CNJ reinicia o estado da consulta", async () => {
    const c = await make();
    await routine(async () => result());
    expect((await db.case.findUniqueOrThrow({ where: { id: c.id } })).datajudSyncedAt).not.toBeNull();
    await updateCase(A.ctx, c.id, { ...caseBase, number: mkCnj("3888888") } as Parameters<typeof updateCase>[2]);
    expect(await state(c.id)).toBeNull();
    expect(await db.case.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ datajudSyncedAt: null, datajudClass: null });
  });

  it("reveza entre escritórios e revalida o processo ao reservar", async () => {
    await routine(async () => result());
    await routine(async () => result(), B.org.id);
    const a1 = await make();
    const a2 = await make();
    const b1 = await make({}, B);
    const seen: string[] = [];
    await runDatajudRoutine({ concurrency: 1, limit: 500, fetcher: async (cnj) => { seen.push(cnj); return result(); } });
    const pos = async (id: string) => seen.indexOf((await db.case.findUniqueOrThrow({ where: { id } })).number!);
    // o 1º de cada escritório vem antes do 2º de qualquer um
    expect(await pos(a1.id)).toBeGreaterThanOrEqual(0);
    expect(await pos(b1.id)).toBeGreaterThanOrEqual(0);
    expect(await pos(b1.id)).toBeLessThan(await pos(a2.id));
    // encerrado depois de escolhido (sem pedido da tela): não é consultado
    const fechado = await make({ status: "CLOSED" });
    let called = false;
    expect(await runDatajudJob(A.org.id, fechado.id, async () => ((called = true), result()))).toBe("BUSY");
    expect(called).toBe(false);
  });

  it("rota do agendador exige o segredo e registra a execução", async () => {
    const prev = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "segredo-de-teste-com-mais-de-24-caracteres";
    await db.organization.updateMany({ data: { datajudEnabled: false } });
    const req = (auth?: string) => new Request("http://x/api/cron/datajud", { method: "POST", headers: auth ? { authorization: auth } : {} });
    try {
      expect((await POST(req())).status).toBe(401);
      const res = await POST(req(`Bearer ${process.env.CRON_SECRET}`));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ selected: 0 });
      expect(await db.jobRun.count({ where: { job: "datajud", status: "OK" } })).toBeGreaterThan(0);
    } finally {
      await db.organization.updateMany({ data: { datajudEnabled: true } });
      if (prev === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prev;
    }
  });
});
