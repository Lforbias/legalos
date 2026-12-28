import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { dateToYmd } from "@/lib/dates/ymd";
import { createMonitor, listMonitors, setMonitorEnabled, syncDjen } from "@/server/services/djen.service";
import { importFromOab } from "@/server/services/oab-preview.service";
import { centralCaptureAlerts } from "@/server/services/central-judicial.service";
import { djenItem, djenPage } from "../fixtures/djen-samples";
import { makeOrgWithOwner } from "./helpers";

const ok = (items: unknown[]) => async () => ({ status: 200, body: djenPage(items) });
const fromOf = (url: string) => new URL(url).searchParams.get("dataDisponibilizacaoInicio")!;

describe("DJEN — constância (respostas SIMULADAS)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  beforeAll(async () => {
    A = await makeOrgWithOwner("djen-const");
  });

  it("monitor novo avisa quem criou; item ilegível deixa PARCIAL com id e link, avança a janela e avisa uma vez", async () => {
    const { id } = await createMonitor(A.ctx, { label: "Ilegível", oabNumber: "66001", oabUf: "BA" });
    expect((await listMonitors(A.ctx)).find((m) => m.id === id)!.recipientIds).toEqual([A.ctx.userId]);
    const r = await syncDjen(A.ctx, id, { http: ok([djenItem({ id: 66001 }), djenItem({ id: 66002, texto: "" })]), pauseMs: 0 });
    expect(r).toMatchObject({ complete: false, imported: 1 });
    const m = await db.djenMonitor.findUniqueOrThrow({ where: { id } });
    expect(m).toMatchObject({ lastStatus: "PARTIAL", checkpoint: null });
    expect(m.lastWindowEnd).not.toBeNull();
    expect(m.lastSuccessAt).not.toBeNull();
    expect(m.lastMessage).toContain("66002");
    expect(m.lastMessage).toContain("exemplo.invalid");
    await syncDjen(A.ctx, id, { http: ok([djenItem({ id: 66002, texto: "" })]), pauseMs: 0 });
    expect(await db.notification.count({ where: { organizationId: A.org.id, kind: "djen.unreadable" } })).toBe(1);
  });

  it("total informado sempre maior que o entregue: a janela desliza em vez de crescer sem limite", async () => {
    const { id } = await createMonitor(A.ctx, { label: "Contagem", oabNumber: "66040", oabUf: "BA" });
    const old = new Date(Date.now() - 60 * 86_400_000);
    await db.djenMonitor.update({ where: { id }, data: { lastWindowEnd: old } });
    const r = await syncDjen(A.ctx, id, { pauseMs: 0, http: async () => ({ status: 200, body: djenPage([djenItem({ id: 66040 })], 9) }) });
    expect(r.complete).toBe(false);
    const m = await db.djenMonitor.findUniqueOrThrow({ where: { id } });
    expect(m.lastStatus).toBe("PARTIAL");
    expect(m.lastWindowEnd!.getTime()).toBeGreaterThan(old.getTime());
    expect(m.checkpoint).toBeNull();
  });

  it("pedir 30 dias num monitor parado há 90 busca desde o ponto pendente", async () => {
    const { id } = await createMonitor(A.ctx, { label: "Parado", oabNumber: "66010", oabUf: "BA" });
    const old = new Date(Date.now() - 90 * 86_400_000);
    await db.djenMonitor.update({ where: { id }, data: { lastWindowEnd: old } });
    let from = "";
    await syncDjen(A.ctx, id, { days: 30, pauseMs: 0, http: async (u) => ((from = fromOf(u)), { status: 200, body: djenPage([]) }) });
    expect(from < dateToYmd(old)).toBe(true);
  });

  it("página 3 falha: avisa o que já entrou; cancelamento posterior marca a publicação", async () => {
    const { id } = await createMonitor(A.ctx, { label: "Falha no meio", oabNumber: "66020", oabUf: "BA" });
    const http = async (u: string) => {
      const page = Number(new URL(u).searchParams.get("pagina"));
      return page < 3 ? { status: 200, body: djenPage([djenItem({ id: 66100 + page, texto: `Publicação da página ${page}.` })], 3) } : { status: 503, body: "" };
    };
    await expect(syncDjen(A.ctx, id, { http, pauseMs: 0 })).rejects.toThrow();
    expect(await db.notification.count({ where: { organizationId: A.org.id, kind: "djen.new", title: { contains: "Falha no meio" } } })).toBe(1);
    await syncDjen(A.ctx, id, { days: 7, http: ok([djenItem({ id: 66101, ativo: false })]), pauseMs: 0 });
    const n = await db.courtNotice.findFirstOrThrow({ where: { organizationId: A.org.id, externalKey: "djen:66101" } });
    expect(n.tags).toContain("cancelada no DJEN");
    expect(n.title).toContain("CANCELADA");
  });

  it("Minha OAB religa o monitor desligado", async () => {
    const { id } = await createMonitor(A.ctx, { label: "Desligado", oabNumber: "66030", oabUf: "BA" });
    await setMonitorEnabled(A.ctx, id, false);
    await importFromOab(A.ctx, { oabNumber: "66030", oabUf: "BA", numbers: [], follow: true }, { http: ok([]), pauseMs: 0 });
    expect((await db.djenMonitor.findUniqueOrThrow({ where: { id } })).enabled).toBe(true);
  });

  it("monitor de cliente verificado há 20 h não vira alarme, nem mostra 'OAB null null'", async () => {
    const client = await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Maria de Souza Lima" } });
    await db.djenMonitor.create({ data: { organizationId: A.org.id, label: "Cliente: Maria", kind: "NAME", searchTerm: "MARIA DE SOUZA LIMA", clientId: client.id, createdById: A.ctx.userId, lastStatus: "OK", lastSuccessAt: new Date(Date.now() - 20 * 3_600_000) } });
    const alerts = await centralCaptureAlerts(A.ctx);
    expect(alerts.filter((a) => a.title.includes("Maria"))).toEqual([]);
    expect(JSON.stringify(alerts)).not.toContain("null null");
  });
});
