import { db } from "@/lib/db/client";
import { audit } from "@/server/services/audit.service";

/**
 * Reconciliação da agenda: fecha no LegalOS o que o Astrea já mostra como concluído/cancelado.
 * Só vai de aberto para fechado, nunca reabre e pula tudo que alguém já mexeu no LegalOS.
 */
export type AgendaEntry = { id: string; type: string; status: string };
export type ReconcileKind = "task" | "deadline" | "event";
type Target = "DONE" | "CANCELED";
type State = { status: string; updatedAt: string; completedAt?: string | null; stageId?: string | null; fulfilledAt?: string | null; validatedAt?: string | null; validatedById?: string | null };
export type ReversalItem = { kind: ReconcileKind; id: string; externalId: string; before: State; after: State };
export type ReconcileReversal = { type: "astrea-reconcile"; organizationId: string; runAt: string; items: ReversalItem[] };

/** Folga entre a gravação do registro e a do import_map (mesma transação do importador). */
const IMPORT_WINDOW_MS = 5 * 60_000;
const ENTITIES: Record<string, string[]> = { tarefa: ["task"], prazo: ["deadline"], audiencia: ["hearing", "event"], atendimento: ["event", "hearing"], evento: ["event", "hearing"] };
const RESOURCE: Record<ReconcileKind, string> = { task: "task", deadline: "deadline", event: "agenda_event" };
const OPEN: Record<ReconcileKind, string[]> = { task: ["TODO", "IN_PROGRESS", "WAITING"], deadline: ["DRAFT", "VALIDATED"], event: ["TODO", "IN_PROGRESS", "WAITING"] };

const norm = (v: unknown) => String(v ?? "").normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

/** Aceita a listagem de agenda do Astrea: uma lista, ou um objeto com a lista (ou várias listas juntadas). */
export function parseAgendaListing(json: unknown): AgendaEntry[] {
  const rows: unknown[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if ("id" in o && "tipo" in o && "status" in o) rows.push(o);
    else Object.values(o).forEach(walk);
  };
  walk(json);
  return rows.map((r) => {
    const o = r as Record<string, unknown>;
    return { id: String(o.id), type: norm(o.tipo), status: norm(o.status), date: typeof o.dataInicio === "string" ? o.dataInicio.slice(0, 10) : null };
  });
}

const targetOf = (status: string): Target | null => (/^(concluid|feito|realizad)/.test(status) ? "DONE" : /^cancelad/.test(status) ? "CANCELED" : null);

export type ReconcileOptions = { organizationId: string; entries: (AgendaEntry & { date?: string | null })[]; apply?: boolean; includeDeadlines?: boolean; actorUserId?: string; saveReversal?: (r: ReconcileReversal) => void; now?: Date };
type Counts = Record<string, number>;
export type ReconcileReport = { apply: boolean; lidos: number; aConcluir: Record<ReconcileKind, number>; aCancelar: Record<ReconcileKind, number>; ignorados: Counts; aplicados: number };

const chunks = <T>(a: T[], n = 1000) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));
const iso = (d: Date | null) => d?.toISOString() ?? null;

export async function reconcileAstrea(o: ReconcileOptions): Promise<ReconcileReport & { reversal: ReconcileReversal }> {
  const { organizationId, apply = false } = o;
  if (apply && (!o.actorUserId || !o.saveReversal)) throw new Error("Para aplicar, informe o usuário e onde salvar a reversão.");
  if (o.actorUserId && !(await db.membership.findFirst({ where: { organizationId, userId: o.actorUserId, status: "ACTIVE" }, select: { id: true } }))) throw new Error("O usuário informado não é membro ativo do escritório.");
  const runAt = o.now ?? new Date();
  const report: ReconcileReport = { apply, lidos: o.entries.length, aConcluir: { task: 0, deadline: 0, event: 0 }, aCancelar: { task: 0, deadline: 0, event: 0 }, ignorados: {}, aplicados: 0 };
  const skip = (why: string, n = 1) => { report.ignorados[why] = (report.ignorados[why] ?? 0) + n; };

  const maps = await db.importMap.findMany({ where: { organizationId, source: "astrea", entity: { in: ["task", "deadline", "hearing", "event"] } }, select: { entity: true, externalId: true, internalId: true, createdAt: true } });
  const byKey = new Map(maps.map((m) => [`${m.entity}:${m.externalId}`, m]));

  type Wanted = { kind: ReconcileKind; externalId: string; internalId: string; importedAt: Date; target: Target; date: string | null };
  const wanted = new Map<string, Wanted | null>();
  for (const e of o.entries) {
    const target = targetOf(e.status);
    const found = (ENTITIES[e.type] ?? []).map((entity) => byKey.get(`${entity}:${e.id}`)).find(Boolean);
    if (!found) { skip(target ? "fechado no Astrea, mas não está no import_map" : "em aberto no Astrea e fora do import_map"); continue; }
    if (!target) { skip("em aberto no Astrea (nada a fazer)"); continue; }
    const kind: ReconcileKind = found.entity === "task" ? "task" : found.entity === "deadline" ? "deadline" : "event";
    const previous = wanted.get(found.internalId);
    if (previous === undefined) wanted.set(found.internalId, { kind, externalId: e.id, internalId: found.internalId, importedAt: found.createdAt, target, date: e.date ?? null });
    else if (previous && previous.target !== target) { wanted.set(found.internalId, null); skip("situações conflitantes no arquivo"); }
    else skip("repetido no arquivo");
  }
  const list = [...wanted.values()].filter((w): w is Wanted => w !== null);

  const items: ReversalItem[] = [];
  for (const kind of ["task", "deadline", "event"] as const) {
    for (const part of chunks(list.filter((w) => w.kind === kind))) {
      const ids = part.map((w) => w.internalId);
      const where = { organizationId, id: { in: ids } };
      const [rows, audits, history, dependencies] = await Promise.all([
        kind === "task" ? db.task.findMany({ where }) : kind === "deadline" ? db.deadline.findMany({ where }) : db.agendaEvent.findMany({ where }),
        db.auditLog.findMany({ where: { organizationId, resourceType: RESOURCE[kind], resourceId: { in: ids } }, select: { resourceId: true } }),
        kind === "task" ? db.taskEvent.findMany({ where: { organizationId, taskId: { in: ids } }, select: { taskId: true } }) : [],
        kind === "task" ? db.taskDependency.findMany({ where: { organizationId, OR: [{ taskId: { in: ids } }, { predecessorId: { in: ids } }] }, select: { taskId: true, predecessorId: true } }) : [],
      ]);
      const touched = new Set([...audits.map((a) => a.resourceId), ...history.map((h) => h.taskId), ...dependencies.flatMap((d) => [d.taskId, d.predecessorId])]);
      const byId = new Map(rows.map((r) => [r.id, r as typeof r & { deletedAt?: Date | null; completedAt?: Date | null; stageId?: string | null; fulfilledAt?: Date | null; validatedAt?: Date | null; validatedById?: string | null }]));
      for (const w of part) {
        const row = byId.get(w.internalId);
        if (!row || row.deletedAt) { skip("excluído no LegalOS"); continue; }
        if (!OPEN[kind].includes(row.status)) { skip("já fechado no LegalOS"); continue; }
        if (touched.has(row.id)) { skip("alterado no LegalOS (auditoria/histórico)"); continue; }
        if (row.updatedAt.getTime() > w.importedAt.getTime() + IMPORT_WINDOW_MS) { skip("alterado no LegalOS (depois da importação)"); continue; }
        const status = kind === "deadline" ? (w.target === "DONE" ? "FULFILLED" : "CANCELED") : w.target;
        // O Astrea não informa quando foi concluído: usa a data do item, nunca no futuro.
        const when = new Date(Math.min(w.date ? Date.parse(`${w.date}T12:00:00Z`) || runAt.getTime() : runAt.getTime(), runAt.getTime())).toISOString();
        const before: State = { status: row.status, updatedAt: row.updatedAt.toISOString() };
        const after: State = { status, updatedAt: runAt.toISOString() };
        if (kind === "deadline") {
          Object.assign(before, { fulfilledAt: iso(row.fulfilledAt ?? null), validatedAt: iso(row.validatedAt ?? null), validatedById: row.validatedById ?? null });
          Object.assign(after, status === "FULFILLED" ? { fulfilledAt: when, validatedAt: before.validatedAt ?? when, validatedById: before.validatedById ?? o.actorUserId ?? null } : { fulfilledAt: before.fulfilledAt, validatedAt: before.validatedAt, validatedById: before.validatedById });
        } else {
          before.completedAt = iso(row.completedAt ?? null);
          after.completedAt = status === "DONE" ? when : null;
          if (kind === "task") { before.stageId = row.stageId ?? null; after.stageId = null; }
        }
        report[w.target === "DONE" ? "aConcluir" : "aCancelar"][kind]++;
        if (kind === "deadline" && !o.includeDeadlines) { skip("prazo (só muda com --incluir-prazos)"); continue; }
        items.push({ kind, id: row.id, externalId: w.externalId, before, after });
      }
    }
  }

  const reversal: ReconcileReversal = { type: "astrea-reconcile", organizationId, runAt: runAt.toISOString(), items };
  if (apply && items.length) {
    o.saveReversal!(reversal); // grava a reversão ANTES de mexer no banco
    for (const part of chunks(items, 200)) {
      await db.$transaction(async (tx) => {
        for (const i of part) {
          if (await write(tx, organizationId, i, i.before, i.after)) report.aplicados++;
          else skip("mudou durante a execução");
        }
      }, { timeout: 60_000 });
    }
    await audit({ action: "import.astrea_reconcile", organizationId, userId: o.actorUserId!, resourceType: "organization", resourceId: organizationId, metadata: { aplicados: report.aplicados, incluiuPrazos: Boolean(o.includeDeadlines) } });
  }
  return { ...report, reversal };
}

/** Grava `to` somente se o registro ainda está exatamente como `from`. */
async function write(tx: Parameters<Parameters<typeof db.$transaction>[0]>[0], organizationId: string, i: ReversalItem, from: State, to: State) {
  const where = { id: i.id, organizationId, status: from.status as never, updatedAt: new Date(from.updatedAt) };
  const date = (v: string | null | undefined) => (v ? new Date(v) : null);
  const base = { status: to.status as never, updatedAt: new Date(to.updatedAt) };
  const r = i.kind === "deadline"
    ? await tx.deadline.updateMany({ where, data: { ...base, fulfilledAt: date(to.fulfilledAt), validatedAt: date(to.validatedAt), validatedById: to.validatedById ?? null } })
    : i.kind === "task"
      ? await tx.task.updateMany({ where: { ...where, deletedAt: null }, data: { ...base, completedAt: date(to.completedAt), stageId: to.stageId ?? null } })
      : await tx.agendaEvent.updateMany({ where: { ...where, deletedAt: null }, data: { ...base, completedAt: date(to.completedAt) } });
  return r.count === 1;
}

/** Desfaz uma execução: só volta o que continua como a reconciliação deixou. Simulação por padrão. */
export async function revertReconcile(reversal: ReconcileReversal, o: { apply?: boolean; actorUserId?: string } = {}) {
  if (reversal.type !== "astrea-reconcile") throw new Error("Este arquivo não é uma reversão da reconciliação.");
  const { organizationId } = reversal;
  let revertiveis = 0, alterados = 0;
  for (const part of chunks(reversal.items, 200)) {
    await db.$transaction(async (tx) => {
      for (const i of part) {
        const where = { id: i.id, organizationId, updatedAt: new Date(i.after.updatedAt) };
        const same = o.apply
          ? await write(tx, organizationId, i, i.after, i.before)
          : Boolean(i.kind === "task" ? await tx.task.count({ where }) : i.kind === "deadline" ? await tx.deadline.count({ where }) : await tx.agendaEvent.count({ where }));
        if (same) revertiveis++; else alterados++;
      }
    }, { timeout: 60_000 });
  }
  if (o.apply && revertiveis) await audit({ action: "import.astrea_reconcile_revert", organizationId, userId: o.actorUserId, resourceType: "organization", resourceId: organizationId, metadata: { revertidos: revertiveis } });
  return { apply: Boolean(o.apply), revertiveis, alterados };
}
