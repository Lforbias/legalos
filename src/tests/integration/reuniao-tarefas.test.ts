import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { listActivities } from "@/server/services/activity.service";
import { completeActivity, undoCompletion } from "@/server/services/quick-complete.service";
import { runAstreaImport } from "@/server/import/astrea-import";
import { parseAgendaListing, reconcileAstrea, revertReconcile, type ReconcileReversal } from "@/server/import/astrea-reconcile";
import { fixAstreaParties, revertPartyFix, type PartyReversal } from "@/server/import/astrea-party-fix";
import { addParty } from "@/server/services/case.service";
import { makeOrgWithOwner } from "./helpers";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function backup(files: Record<string, Record<string, string>[]>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astrea-r-"));
  dirs.push(dir);
  const q = (v: string) => `"${v.replaceAll('"', '""')}"`;
  for (const [name, rows] of Object.entries(files)) {
    const header = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    fs.writeFileSync(path.join(dir, `${name}.csv`), [header, ...rows.map((r) => header.map((h) => r[h] ?? ""))].map((r) => r.map(q).join(",")).join("\n"));
  }
  return dir;
}

describe("Agenda: totais reais, atrasados à parte e paginação", () => {
  it("antigos não escondem os atuais e a contagem não depende da página", async () => {
    const a = await makeOrgWithOwner("totais");
    await db.task.createMany({ data: Array.from({ length: 320 }, (_, i) => ({ organizationId: a.org.id, title: `Antiga ${i}`, dueDate: new Date("2024-01-10T00:00:00Z") })) });
    await db.task.create({ data: { organizationId: a.org.id, title: "Atual", dueDate: new Date("2099-01-10T00:00:00Z") } });
    await db.task.create({ data: { organizationId: a.org.id, title: "Sem data" } });
    const period = await listActivities(a.ctx, { from: "2099-01-01", to: "2099-01-31" });
    expect(period.items.map((i) => i.title)).toEqual(["Atual"]);
    expect(period).toMatchObject({ total: 1, overdue: 0 });
    const first = await listActivities(a.ctx, { to: "2025-01-01" }, { take: 100, desc: true });
    const last = await listActivities(a.ctx, { to: "2025-01-01" }, { take: 100, offset: 300, desc: true });
    expect([first.total, first.overdue, first.counts.TASK, first.items.length, last.items.length, last.truncated]).toEqual([320, 320, 320, 100, 20, false]);
    expect(new Set([...first.items, ...last.items].map((i) => i.id)).size).toBe(120);
    expect((await listActivities(a.ctx, {}, { undated: true })).items.map((i) => i.title)).toEqual(["Sem data"]);
  });

  it("páginas misturam tarefa e compromisso sem repetir nem pular", async () => {
    const a = await makeOrgWithOwner("paginas");
    for (let d = 1; d <= 6; d++) {
      await db.task.create({ data: { organizationId: a.org.id, title: `T${d}`, dueDate: new Date(`2030-01-0${d}T00:00:00Z`) } });
      await db.agendaEvent.create({ data: { organizationId: a.org.id, title: `E${d}`, kind: d % 2 ? "HEARING" : "MEETING", startsAt: new Date(`2030-01-0${d}T15:00:00Z`) } });
    }
    for (const desc of [false, true]) {
      const all = (await listActivities(a.ctx, {}, { desc })).items.map((i) => i.title);
      const pages: string[] = [];
      for (let offset = 0; offset < 12; offset += 5) pages.push(...(await listActivities(a.ctx, {}, { take: 5, offset, desc })).items.map((i) => i.title));
      expect(pages).toEqual(all);
      expect(all).toHaveLength(12);
    }
    expect((await listActivities(a.ctx)).counts).toEqual({ TASK: 6, DEADLINE: 0, HEARING: 3, EVENT: 3 });
  });
});

describe("Concluir com um clique", () => {
  it("conclui e desfaz voltando à situação anterior", async () => {
    const a = await makeOrgWithOwner("rapido"), b = await makeOrgWithOwner("rapido-fora");
    const t = await db.task.create({ data: { organizationId: a.org.id, title: "Tarefa", status: "IN_PROGRESS" } });
    const e = await db.agendaEvent.create({ data: { organizationId: a.org.id, title: "Audiência", kind: "HEARING", startsAt: new Date() } });
    await expect(completeActivity(b.ctx, "TASK", t.id)).rejects.toThrow();
    for (const [kind, id, before] of [["TASK", t.id, "IN_PROGRESS"], ["EVENT", e.id, "TODO"]] as const) {
      const read = () => (kind === "TASK" ? db.task.findUniqueOrThrow({ where: { id } }) : db.agendaEvent.findUniqueOrThrow({ where: { id } }));
      const done = await completeActivity(a.ctx, kind, id);
      expect((await read()).status).toBe("DONE");
      await expect(completeActivity(a.ctx, kind, id)).rejects.toThrow(/encerrada/);
      await undoCompletion(a.ctx, done);
      expect(await read()).toMatchObject({ status: before, completedAt: null });
      await expect(undoCompletion(a.ctx, done)).rejects.toThrow(/mudou/);
    }
  });
});

const BASE = {
  Qualificações: [{ Código: "q1", Nome: "Autor", Tipo: "Ativo" }, { Código: "qa", Nome: "Advogado", Tipo: "Neutro" }],
  Contatos: ["c1", "c2", "c3"].map((c) => ({ Código: c, Nome: `Pessoa ${c}`, "Tipo do contato": "Pessoa Física", Classificação: "Cliente" })),
  Processos: [{ Código: "p1", Titulo: "Caso A", Tipo: "Processo", Status: "Ativo", Clientes: "c1", "Qualificações dos clientes": "q1", "Contatos das partes": "c2; c3", "Qualificações das partes": "qa; q1" }],
};
const parties = (organizationId: string) => db.caseParty.findMany({ where: { organizationId }, orderBy: { name: "asc" } });
const view = async (org: string) => (await parties(org)).map((p) => [p.name, p.isOurClient, Boolean(p.clientId)]);

describe("importador: situações e partes", () => {
  it("audiência e atendimento Feito/Cancelado não entram como abertos; parte com cadastro não é cliente", async () => {
    const a = await makeOrgWithOwner("status");
    const dir = backup({
      ...BASE,
      Audiências: [["a1", "Feito"], ["a2", "Cancelado"], ["a3", "Em progresso"]].map(([c, s]) => ({ Código: c!, Nome: c!, "Data de início": "2025-04-23", "Hora de início": "08:00", Status: s! })),
      Eventos: [{ Código: "e1", Descrição: "e1", "Data de início": "2025-04-24", "Dia inteiro": "Sim", Status: "Feito" }],
    });
    await runAstreaImport({ organizationId: a.org.id, importerUserId: a.owner.id, dir });
    const events = await db.agendaEvent.findMany({ where: { organizationId: a.org.id }, orderBy: { title: "asc" } });
    expect(events.map((e) => [e.title, e.status, Boolean(e.completedAt)])).toEqual([["a1", "DONE", true], ["a2", "CANCELED", false], ["a3", "TODO", false], ["e1", "DONE", true]]);
    expect(await view(a.org.id)).toEqual([["Pessoa c1", true, true], ["Pessoa c2", false, false], ["Pessoa c3", false, false]]);
  });
});

describe("correção das partes já importadas", () => {
  it("simula, aplica só no que veio da importação e desfaz", async () => {
    const a = await makeOrgWithOwner("partes");
    const dir = backup(BASE);
    await runAstreaImport({ organizationId: a.org.id, importerUserId: a.owner.id, dir });
    // reproduz o erro antigo
    for (const name of ["Pessoa c2", "Pessoa c3"]) {
      const c = await db.client.findFirstOrThrow({ where: { organizationId: a.org.id, name } });
      await db.caseParty.updateMany({ where: { organizationId: a.org.id, name }, data: { clientId: c.id, isOurClient: true } });
    }
    const before = await view(a.org.id);
    const simulated = await fixAstreaParties({ organizationId: a.org.id, dir });
    expect(simulated).toMatchObject({ desmarcar: 2, advogados: 1, aplicados: 0 });
    expect(await view(a.org.id)).toEqual(before);

    // vínculo refeito à mão no LegalOS não é tocado
    const c3 = (await parties(a.org.id)).find((p) => p.name === "Pessoa c3")!;
    await db.caseParty.delete({ where: { id: c3.id } });
    await addParty(a.ctx, c3.caseId, { clientId: c3.clientId!, role: "PLAINTIFF", name: "", document: "", lawyerName: "" } as never);
    let saved: PartyReversal | undefined;
    const applied = await fixAstreaParties({ organizationId: a.org.id, dir, apply: true, actorUserId: a.owner.id, saveReversal: (r) => (saved = r) });
    expect(applied).toMatchObject({ aplicados: 1, ignorados: { "vínculo feito no LegalOS": 1 } });
    expect(await view(a.org.id)).toEqual([["Pessoa c1", true, true], ["Pessoa c2", false, false], ["Pessoa c3", true, true]]);
    expect(await revertPartyFix(saved!, { apply: true, actorUserId: a.owner.id })).toMatchObject({ revertiveis: 1, alterados: 0 });
    expect(await view(a.org.id)).toEqual(before);
  });
});

describe("reconciliação da agenda com o Astrea", () => {
  it("simula por padrão, só fecha o que está aberto e intocado, exige flag para prazo e reverte", async () => {
    const a = await makeOrgWithOwner("recon");
    const org = a.org.id;
    const dir = backup({
      ...BASE,
      Tarefas: ["t1", "t2", "t3", "t4"].map((c) => ({ Código: c, Descrição: c, Realizada: c === "t4" ? "Sim" : "Não", "Data de criação": "01/10/2024" })),
      Audiências: [{ Código: "a1", Nome: "a1", "Data de início": "2025-04-23", Status: "Em progresso" }],
      Eventos: [{ Código: "e1", Descrição: "e1", "Data de início": "2025-04-24", Status: "Em progresso" }],
      Prazos: [{ Código: "d1", Nome: "d1", "Data de vencimento": "2025-05-01", Processo: "p1", Status: "Em progresso" }],
    });
    await runAstreaImport({ organizationId: org, importerUserId: a.owner.id, dir });
    const task = (title: string) => db.task.findFirstOrThrow({ where: { organizationId: org, title } });
    const t2 = await task("t2");
    await completeActivity(a.ctx, "TASK", t2.id).then((c) => undoCompletion(a.ctx, c)); // mexida no LegalOS
    const item = (id: string, tipo: string, status: string) => ({ id, tipo, status, dataInicio: "2025-04-23" });
    const entries = parseAgendaListing({ itens: [
      item("t1", "tarefa", "concluido"), item("t2", "tarefa", "concluido"), item("t3", "tarefa", "pendente"), item("t4", "tarefa", "pendente"),
      item("a1", "audiencia", "cancelado"), item("e1", "atendimento", "concluido"), item("d1", "prazo", "concluido"), item("zz", "tarefa", "concluido"),
    ] });
    const states = async () => [
      ...(await db.task.findMany({ where: { organizationId: org }, orderBy: { title: "asc" } })).map((t) => t.status),
      ...(await db.agendaEvent.findMany({ where: { organizationId: org }, orderBy: { title: "asc" } })).map((e) => e.status),
      (await db.deadline.findFirstOrThrow({ where: { organizationId: org } })).status,
    ];
    const before = ["TODO", "TODO", "TODO", "DONE", "TODO", "TODO", "DRAFT"];
    expect(await states()).toEqual(before);

    const dry = await reconcileAstrea({ organizationId: org, entries });
    expect(dry.reversal.items).toHaveLength(3);
    expect(dry.ignorados).toMatchObject({ "alterado no LegalOS (auditoria/histórico)": 1, "prazo (só muda com --incluir-prazos)": 1, "fechado no Astrea, mas não está no import_map": 1 });
    expect(await states()).toEqual(before);

    let saved: ReconcileReversal | undefined;
    const run = (includeDeadlines: boolean) => reconcileAstrea({ organizationId: org, entries, apply: true, includeDeadlines, actorUserId: a.owner.id, saveReversal: (r) => (saved = r) });
    expect((await run(false)).aplicados).toBe(3);
    expect(await states()).toEqual(["DONE", "TODO", "TODO", "DONE", "CANCELED", "DONE", "DRAFT"]);
    const first = saved!;
    expect((await run(true)).aplicados).toBe(1);
    expect((await states()).at(-1)).toBe("FULFILLED");
    expect((await run(true)).aplicados).toBe(0);

    expect(await revertReconcile(saved!, { apply: true, actorUserId: a.owner.id })).toMatchObject({ revertiveis: 1, alterados: 0 });
    expect(await revertReconcile(first)).toMatchObject({ apply: false, revertiveis: 3 });
    expect(await revertReconcile(first, { apply: true, actorUserId: a.owner.id })).toMatchObject({ revertiveis: 3 });
    expect(await states()).toEqual(before);
    // revertido volta a ser elegível
    expect((await reconcileAstrea({ organizationId: org, entries })).reversal.items).toHaveLength(3);
  });
});
