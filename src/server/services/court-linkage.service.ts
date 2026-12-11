import { db } from "@/lib/db/client";
import { UFS } from "@/lib/mni/tribunals";
import { EPROC_PORTAL_TARGETS } from "@/lib/robots/eproc/targets";
import { PJE_TARGETS } from "@/lib/robots/pje/targets";
import { assertCan, type TenantContext } from "@/server/context";

/**
 * Painel de vinculação com os tribunais: para cada tribunal onde o escritório tem processos, junta o que o sistema sabe
 * (conector existente, acesso ligado, últimos trabalhos do robô, processos sincronizados) e diz em português por que a
 * vinculação está ou não funcionando. Só leitura.
 */

/** Sigla do tribunal pelo número CNJ (segmento J + tribunal TR). */
export function courtCodeOfCnj(cnj: string | null | undefined): string | null {
  const m = /^\d{7}-\d{2}\.\d{4}\.(\d)\.(\d{2})\.\d{4}$/.exec((cnj ?? "").trim());
  if (!m) return null;
  const seg = m[1]!;
  const tr = Number(m[2]);
  if (seg === "8") { const uf = UFS[tr - 1]; return uf ? (uf === "DF" ? "TJDFT" : `TJ${uf}`) : null; }
  if (seg === "5") return tr === 0 ? "TST" : `TRT${tr}`;
  if (seg === "4") return tr === 0 ? "CJF" : `TRF${tr}`;
  if (seg === "3") return "STJ";
  if (seg === "1") return "STF";
  if (seg === "6") return tr === 0 ? "TSE" : `TRE-${UFS[tr - 1] ?? tr}`;
  if (seg === "9") return `TJM-${UFS[tr - 1] ?? tr}`;
  if (seg === "7") return "STM";
  return null;
}

type Connector = { key: string; system: "pje" | "eproc"; degree: string; label: string };
const CONNECTORS = new Map<string, Connector[]>();
for (const t of PJE_TARGETS) {
  const code = t.key.split("-")[0]!.toUpperCase();
  CONNECTORS.set(code, [...(CONNECTORS.get(code) ?? []), { key: t.key, system: "pje", degree: t.key.endsWith("2g") ? "2" : "1", label: t.label }]);
}
for (const t of EPROC_PORTAL_TARGETS) CONNECTORS.set(t.courtCode, [...(CONNECTORS.get(t.courtCode) ?? []), { key: t.key, system: "eproc", degree: t.degree, label: t.label }]);

export type LinkTone = "ok" | "warning" | "error" | "neutral";
export type LinkCaseRow = { caseId: string; number: string; title: string; lastSyncAt: string | null; syncStatus: string | null; lastAttempt: { at: string; ok: boolean; reason: string } | null };
export type LinkCourtRow = {
  court: string;
  cases: number;
  monitored: number;
  synced: number;
  syncedRecently: number;
  failed: number;
  never: number;
  connectors: { system: string; degree: string; label: string }[];
  accesses: { id: string; label: string; system: string; target: string; enabled: boolean; status: string; statusMessage: string | null; lastLoginAt: string | null; lastSyncAt: string | null }[];
  lastJob: { kind: string; status: string; message: string | null; at: string; queuedFor: number | null } | null;
  diagnosis: { tone: LinkTone; title: string; detail: string };
  problemCases: LinkCaseRow[];
};
export type LinkageOverview = { totals: { cases: number; withCnj: number; covered: number; synced: number; failed: number; never: number; withoutConnector: number }; courts: LinkCourtRow[]; workerStalled: boolean };

const RECENT_MS = 7 * 24 * 3600_000;
const STALL_MS = 15 * 60_000;

/** Traduz a mensagem técnica do robô para o motivo que o escritório entende. */
export function explainRobotMessage(message: string | null | undefined): string {
  const m = (message ?? "").trim();
  if (!m) return "Sem detalhe registrado.";
  if (/aguardar o resultado do processo|waitForFunction|Timeout \d+ms/i.test(m)) return "O processo não apareceu no tribunal no tempo de espera. Provavelmente não está neste sistema (ex.: ainda no e-SAJ ou físico) ou o número está diferente.";
  if (/n[aã]o (foi )?encontrad|nenhum processo|inexistente/i.test(m)) return "O tribunal informou que o processo não foi encontrado neste sistema.";
  if (/sigilo|segredo de justi/i.test(m)) return "Processo sigiloso: o tribunal não mostra para esta credencial.";
  if (/login|autentica|credencial|senha|certificado|2fa|dois fatores|c[oó]digo/i.test(m) && /recus|inv[aá]lid|falh|expir|negad/i.test(m)) return "O tribunal recusou o login (certificado, senha ou autenticador). Atualize a credencial e valide de novo.";
  if (/sess[aã]o/i.test(m) && /expir|caiu/i.test(m)) return "A sessão no tribunal expirou durante o trabalho; a próxima rodada faz login de novo.";
  if (/captcha|rob[oô]|bloque|firewall|403|access denied/i.test(m)) return "O tribunal bloqueou o acesso automatizado nesta rodada.";
  if (/net::|ECONN|ENOTFOUND|ETIMEDOUT|indispon/i.test(m)) return "O portal do tribunal não respondeu (fora do ar ou lento).";
  return m.length > 220 ? `${m.slice(0, 220)}…` : m;
}

function caseIdsOf(summary: unknown): { single: string | null; batch: string[]; results: Record<string, { ok: boolean; message: string; at: string }> } {
  const s = summary && typeof summary === "object" && !Array.isArray(summary) ? (summary as Record<string, unknown>) : {};
  const results: Record<string, { ok: boolean; message: string; at: string }> = {};
  if (s.batchResults && typeof s.batchResults === "object") {
    for (const [k, v] of Object.entries(s.batchResults as Record<string, unknown>)) {
      if (v && typeof v === "object") {
        const r = v as Record<string, unknown>;
        results[k] = { ok: r.ok === true, message: typeof r.message === "string" ? r.message : "", at: typeof r.at === "string" ? r.at : "" };
      }
    }
  }
  return { single: typeof s.caseId === "string" && s.caseId ? s.caseId : null, batch: Array.isArray(s.caseIds) ? s.caseIds.filter((x): x is string => typeof x === "string") : [], results };
}

export async function linkageOverview(ctx: TenantContext, now: Date = new Date()): Promise<LinkageOverview> {
  assertCan(ctx, "integrations:manage");
  const org = ctx.organizationId;
  const [cases, accesses, syncs, jobs] = await Promise.all([
    db.case.findMany({ where: { organizationId: org, deletedAt: null, status: { not: "CLOSED" } }, select: { id: true, number: true, title: true, courtMonitoring: true } }),
    db.portalAccess.findMany({ where: { organizationId: org }, select: { id: true, label: true, system: true, target: true, enabled: true, status: true, statusMessage: true, lastLoginAt: true, lastSyncAt: true } }),
    db.courtSync.findMany({ where: { organizationId: org }, orderBy: { retrievedAt: "desc" }, distinct: ["caseId"], select: { caseId: true, status: true, retrievedAt: true } }),
    db.robotJob.findMany({ where: { organizationId: org, createdAt: { gte: new Date(now.getTime() - 30 * 24 * 3600_000) } }, orderBy: { createdAt: "desc" }, take: 400, select: { accessId: true, kind: true, status: true, message: true, summary: true, createdAt: true, startedAt: true, finishedAt: true, runAfter: true } }),
  ]);
  const syncOf = new Map(syncs.map((s) => [s.caseId, s]));
  // última tentativa do robô por processo (trabalho individual ou resultado dentro de um lote)
  const attempt = new Map<string, { at: string; ok: boolean; reason: string }>();
  for (const j of jobs) {
    if (j.kind !== "SYNC_CASE" || j.status === "QUEUED" || j.status === "RUNNING") continue;
    const at = (j.finishedAt ?? j.createdAt).toISOString();
    const ids = caseIdsOf(j.summary);
    for (const [cid, r] of Object.entries(ids.results)) if (!attempt.has(cid)) attempt.set(cid, { at: r.at || at, ok: r.ok, reason: r.ok ? "Sincronizado." : explainRobotMessage(r.message) });
    if (ids.single && !attempt.has(ids.single)) {
      const ok = j.status === "DONE" && !/falhou|failed/i.test(j.message ?? "");
      attempt.set(ids.single, { at, ok, reason: ok ? "Sincronizado." : explainRobotMessage(j.message) });
    }
  }
  const accessCourt = (a: { system: string; target: string }) => (a.system === "pje" ? a.target.split("-")[0]!.toUpperCase() : EPROC_PORTAL_TARGETS.find((t) => t.key === a.target)?.courtCode ?? a.target.split("-")[0]!.toUpperCase());
  const lastJobOf = new Map<string, (typeof jobs)[number]>();
  for (const j of jobs) if (!lastJobOf.has(j.accessId)) lastJobOf.set(j.accessId, j);
  let workerStalled = false;

  const byCourt = new Map<string, typeof cases>();
  let withCnj = 0;
  for (const c of cases) {
    const code = courtCodeOfCnj(c.number);
    if (!code) continue;
    withCnj++;
    byCourt.set(code, [...(byCourt.get(code) ?? []), c]);
  }
  for (const a of accesses) if (!byCourt.has(accessCourt(a))) byCourt.set(accessCourt(a), []);

  const rows: LinkCourtRow[] = [];
  for (const [court, list] of byCourt) {
    const connectors = CONNECTORS.get(court) ?? [];
    const acc = accesses.filter((a) => accessCourt(a) === court);
    const monitored = list.filter((c) => c.courtMonitoring);
    const recentCut = now.getTime() - RECENT_MS;
    let synced = 0, syncedRecently = 0, failed = 0, never = 0;
    const problems: LinkCaseRow[] = [];
    for (const c of monitored) {
      const s = syncOf.get(c.id);
      const at = attempt.get(c.id) ?? null;
      if (s) { synced++; if (s.retrievedAt.getTime() >= recentCut) syncedRecently++; }
      if (at && !at.ok) failed++;
      if (!s && !at) never++;
      if ((at && !at.ok) || !s) problems.push({ caseId: c.id, number: c.number ?? "", title: c.title, lastSyncAt: s?.retrievedAt.toISOString() ?? null, syncStatus: s?.status ?? null, lastAttempt: at });
    }
    // trabalho mais recente entre os acessos deste tribunal
    const js = acc.map((a) => lastJobOf.get(a.id)).filter((j): j is (typeof jobs)[number] => Boolean(j)).sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime());
    const j = js[0] ?? null;
    const queuedFor = j && j.status === "QUEUED" && j.runAfter.getTime() < now.getTime() ? now.getTime() - j.runAfter.getTime() : null;
    if (queuedFor !== null && queuedFor > STALL_MS) workerStalled = true;
    const lastJob = j ? { kind: j.kind, status: j.status, message: j.message, at: (j.finishedAt ?? j.startedAt ?? j.createdAt).toISOString(), queuedFor } : null;

    const on = acc.filter((a) => a.enabled);
    const connected = on.filter((a) => a.status === "CONNECTED");
    const hours = (ms: number) => (ms < 3600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${Math.round(ms / 3600_000)} h`);
    let diagnosis: LinkCourtRow["diagnosis"];
    if (!connectors.length) diagnosis = { tone: "neutral", title: "Sem robô para este tribunal", detail: "Os processos daqui são acompanhados só pelas publicações do Diário (DJEN). Não há conector automático para este tribunal ainda." };
    else if (!acc.length) diagnosis = { tone: "warning", title: "Tribunal não ligado", detail: `Há conector (${[...new Set(connectors.map((x) => x.system === "pje" ? "PJe" : "eproc"))].join(" e ")}), mas o escritório não ligou o acesso. Ligue em “Tribunais disponíveis”.` };
    else if (!on.length) diagnosis = { tone: "warning", title: "Acesso desligado", detail: "O acesso existe mas está desligado; o robô não trabalha neste tribunal." };
    else if (queuedFor !== null && queuedFor > STALL_MS) diagnosis = { tone: "error", title: `Na fila há ${hours(queuedFor)}`, detail: "O trabalho foi pedido mas o robô do servidor não começou. O serviço do robô (worker) pode estar parado ou ocupado com outro tribunal." };
    else if (!connected.length) diagnosis = { tone: "error", title: "Login não validado", detail: explainRobotMessage(on[0]?.statusMessage ?? j?.message) };
    else if (j && j.status === "FAILED" && /^Login validado; a sincroniza[cç][aã]o do processo falhou/i.test(j.message ?? "")) diagnosis = { tone: "error", title: "Login ok, mas a busca do processo falhou", detail: explainRobotMessage(j.message) };
    else if (j && j.status === "FAILED" && /^Login validado; a importa[cç][aã]o do acervo falhou/i.test(j.message ?? "")) diagnosis = { tone: "error", title: "Login ok, mas a leitura do acervo falhou", detail: explainRobotMessage(j.message) };
    else if (j && j.status === "FAILED") diagnosis = { tone: "error", title: "Última rodada falhou", detail: explainRobotMessage(j.message) };
    else if (j && j.status === "WAITING_PERSON") diagnosis = { tone: "warning", title: "Esperando uma pessoa", detail: j.message ?? "O tribunal pediu uma ação manual (ex.: código ou confirmação)." };
    else if (monitored.length && never === monitored.length) diagnosis = { tone: "warning", title: "Nenhum processo sincronizado ainda", detail: `O login funciona, mas nenhum dos ${monitored.length} processo(s) foi buscado no tribunal. Use “Sincronizar todos os processos”.` };
    else if (failed || never) diagnosis = { tone: "warning", title: `${failed + never} processo(s) sem vínculo`, detail: `${failed} falharam na última tentativa e ${never} nunca foram buscados. Veja a lista abaixo.` };
    else diagnosis = { tone: "ok", title: "Vinculação funcionando", detail: `${syncedRecently} de ${monitored.length} processo(s) atualizados nos últimos 7 dias.` };

    rows.push({
      court, cases: list.length, monitored: monitored.length, synced, syncedRecently, failed, never,
      connectors: connectors.map((x) => ({ system: x.system, degree: x.degree, label: x.label })),
      accesses: acc.map((a) => ({ id: a.id, label: a.label, system: a.system, target: a.target, enabled: a.enabled, status: a.status, statusMessage: a.statusMessage, lastLoginAt: a.lastLoginAt?.toISOString() ?? null, lastSyncAt: a.lastSyncAt?.toISOString() ?? null })),
      lastJob, diagnosis,
      problemCases: problems.sort((x, y) => Number(Boolean(y.lastAttempt && !y.lastAttempt.ok)) - Number(Boolean(x.lastAttempt && !x.lastAttempt.ok))).slice(0, 50),
    });
  }
  const order: Record<LinkTone, number> = { error: 0, warning: 1, ok: 2, neutral: 3 };
  rows.sort((a, b) => order[a.diagnosis.tone] - order[b.diagnosis.tone] || b.cases - a.cases);
  const covered = rows.filter((r) => r.connectors.length).reduce((n, r) => n + r.cases, 0);
  return {
    totals: { cases: cases.length, withCnj, covered, synced: rows.reduce((n, r) => n + r.synced, 0), failed: rows.reduce((n, r) => n + r.failed, 0), never: rows.reduce((n, r) => n + r.never, 0), withoutConnector: rows.filter((r) => !r.connectors.length).reduce((n, r) => n + r.cases, 0) },
    courts: rows,
    workerStalled,
  };
}

/* ───────────── Cobertura por processo: o que vigia cada processo e quais estão descobertos ───────────── */

const STALE_NEWS_DAYS = 90;
const DJEN_HEALTHY_MS = 36 * 3600_000;

export type CoverageSource = { key: "tribunal" | "diario"; label: string; ok: boolean; detail: string };
export type CaseCoverage = { caseId: string; number: string | null; title: string; court: string | null; covered: boolean; stale: boolean; lastNewsAt: string | null; sources: CoverageSource[]; reason: string | null };
export type CoverageOverview = { total: number; covered: number; uncovered: CaseCoverage[]; stale: CaseCoverage[]; djenHealthy: boolean; djenMonitors: number };

type CoverageInput = {
  c: { id: string; number: string | null; title: string; createdAt: Date };
  lastSync: Date | null; lastNotice: Date | null; lastMovement: Date | null; lastDjen: Date | null;
  connectedCourts: Set<string>; djen: { healthy: boolean; count: number }; now: Date;
};

function computeCoverage(i: CoverageInput): CaseCoverage {
  const court = courtCodeOfCnj(i.c.number);
  const hasConnector = Boolean(court && CONNECTORS.get(court)?.length);
  const connected = Boolean(court && i.connectedCourts.has(court));
  const recentSync = Boolean(i.lastSync && i.now.getTime() - i.lastSync.getTime() <= RECENT_MS);
  const ago = (d: Date | null) => (d ? `${Math.max(0, Math.round((i.now.getTime() - d.getTime()) / 86_400_000))} dia(s)` : null);
  const tribunal: CoverageSource = {
    key: "tribunal", label: "Tribunal (robô)", ok: recentSync,
    detail: !court ? "Sem número CNJ válido." : !hasConnector ? `Sem robô para ${court}.` : !connected ? `${court} não está ligado em Fontes e conexões.` : !i.lastSync ? "Ligado, mas este processo ainda não foi buscado." : recentSync ? `Atualizado há ${ago(i.lastSync)}.` : `Última busca há ${ago(i.lastSync)}.`,
  };
  const diario: CoverageSource = {
    key: "diario", label: "Diário (DJEN)", ok: i.djen.healthy,
    detail: !i.djen.count ? "Nenhum monitoramento do DJEN cadastrado." : !i.djen.healthy ? "O monitoramento do DJEN não roda com sucesso há mais de 36 h." : i.lastDjen ? `Monitorando; última publicação deste processo há ${ago(i.lastDjen)}.` : "Monitorando pela OAB/nome; nenhuma publicação deste processo ainda.",
  };
  const covered = tribunal.ok || diario.ok;
  const last = [i.lastNotice, i.lastMovement].filter((d): d is Date => Boolean(d)).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const ref = last ?? i.c.createdAt;
  const stale = covered && i.now.getTime() - ref.getTime() > STALE_NEWS_DAYS * 86_400_000;
  const reason = !covered
    ? [tribunal.detail, diario.detail].join(" ")
    : stale
      ? `Nenhuma intimação ou movimentação há mais de ${STALE_NEWS_DAYS} dias. Confira se o processo está parado ou se a OAB monitorada é a que atua nele.`
      : null;
  return { caseId: i.c.id, number: i.c.number, title: i.c.title, court, covered, stale, lastNewsAt: last?.toISOString() ?? null, sources: [tribunal, diario], reason };
}

async function coverageInputs(organizationId: string, caseIds: string[] | null, now: Date) {
  const caseWhere = { organizationId, deletedAt: null, status: { not: "CLOSED" as const }, courtMonitoring: true, number: { not: null }, ...(caseIds ? { id: { in: caseIds } } : {}) };
  const [cases, syncs, notices, djenNotices, movements, accesses, monitors] = await Promise.all([
    db.case.findMany({ where: caseWhere, select: { id: true, number: true, title: true, createdAt: true }, take: 5000 }),
    db.courtSync.groupBy({ by: ["caseId"], where: { organizationId, ...(caseIds ? { caseId: { in: caseIds } } : {}) }, _max: { retrievedAt: true } }),
    db.courtNotice.groupBy({ by: ["caseId"], where: { organizationId, deletedAt: null, caseId: caseIds ? { in: caseIds } : { not: null } }, _max: { createdAt: true } }),
    db.courtNotice.groupBy({ by: ["caseId"], where: { organizationId, deletedAt: null, sourceSystem: "djen", caseId: caseIds ? { in: caseIds } : { not: null } }, _max: { createdAt: true } }),
    db.caseEvent.groupBy({ by: ["caseId"], where: { organizationId, kind: "COURT_MOVEMENT", ...(caseIds ? { caseId: { in: caseIds } } : {}) }, _max: { occurredAt: true } }),
    db.portalAccess.findMany({ where: { organizationId, enabled: true, status: { in: ["CONNECTED", "SYNCING"] } }, select: { system: true, target: true } }),
    db.djenMonitor.findMany({ where: { organizationId, enabled: true }, select: { lastSuccessAt: true } }),
  ]);
  const m = <T extends { caseId: string | null }>(rows: T[], pick: (r: T) => Date | null | undefined) => new Map(rows.filter((r) => r.caseId).map((r) => [r.caseId!, pick(r) ?? null]));
  const connectedCourts = new Set(accesses.map((a) => (a.system === "pje" ? a.target.split("-")[0]!.toUpperCase() : EPROC_PORTAL_TARGETS.find((t) => t.key === a.target)?.courtCode ?? a.target.split("-")[0]!.toUpperCase())));
  const djen = { count: monitors.length, healthy: monitors.some((x) => x.lastSuccessAt && now.getTime() - x.lastSuccessAt.getTime() <= DJEN_HEALTHY_MS) };
  return { cases, sync: m(syncs, (r) => r._max.retrievedAt), notice: m(notices, (r) => r._max.createdAt), djenN: m(djenNotices, (r) => r._max.createdAt), mov: m(movements, (r) => r._max.occurredAt), connectedCourts, djen };
}

export async function coverageOverview(ctx: TenantContext, now: Date = new Date()): Promise<CoverageOverview> {
  assertCan(ctx, "integrations:manage");
  const d = await coverageInputs(ctx.organizationId, null, now);
  const all = d.cases.map((c) => computeCoverage({ c, lastSync: d.sync.get(c.id) ?? null, lastNotice: d.notice.get(c.id) ?? null, lastMovement: d.mov.get(c.id) ?? null, lastDjen: d.djenN.get(c.id) ?? null, connectedCourts: d.connectedCourts, djen: d.djen, now }));
  return {
    total: all.length,
    covered: all.filter((x) => x.covered).length,
    uncovered: all.filter((x) => !x.covered).slice(0, 200),
    stale: all.filter((x) => x.stale).sort((a, b) => (a.lastNewsAt ?? "").localeCompare(b.lastNewsAt ?? "")).slice(0, 200),
    djenHealthy: d.djen.healthy,
    djenMonitors: d.djen.count,
  };
}

/** Cobertura de um processo (tela do processo). Só leitura; respeita quem pode ver o processo. */
export async function caseCoverage(ctx: TenantContext, caseId: string, now: Date = new Date()): Promise<CaseCoverage | null> {
  assertCan(ctx, "cases:read");
  const d = await coverageInputs(ctx.organizationId, [caseId], now);
  const c = d.cases[0];
  if (!c) return null;
  return computeCoverage({ c, lastSync: d.sync.get(c.id) ?? null, lastNotice: d.notice.get(c.id) ?? null, lastMovement: d.mov.get(c.id) ?? null, lastDjen: d.djenN.get(c.id) ?? null, connectedCourts: d.connectedCourts, djen: d.djen, now });
}

/* ───────────── Ligar de uma vez os PJe onde o escritório tem processos ───────────── */

export type RecommendedPjeTarget = { key: string; label: string; court: string; cases: number };

/** Tribunais PJe (do recorte regional) onde o escritório tem processos monitorados e esta pessoa ainda não ligou o acesso. */
export async function recommendedPjeTargets(ctx: TenantContext): Promise<RecommendedPjeTarget[]> {
  assertCan(ctx, "integrations:manage");
  const { isRegionalPjeTarget } = await import("./portal-access.service");
  const [cases, mine] = await Promise.all([
    db.case.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, status: { not: "CLOSED" }, courtMonitoring: true, number: { not: null } }, select: { number: true }, take: 5000 }),
    db.portalAccess.findMany({ where: { organizationId: ctx.organizationId, userId: ctx.userId, system: "pje" }, select: { target: true } }),
  ]);
  const count = new Map<string, number>();
  for (const c of cases) { const k = courtCodeOfCnj(c.number); if (k) count.set(k, (count.get(k) ?? 0) + 1); }
  const have = new Set(mine.map((m) => m.target));
  return PJE_TARGETS.filter((t) => isRegionalPjeTarget(t) && !have.has(t.key) && count.has(t.key.split("-")[0]!.toUpperCase()))
    .map((t) => ({ key: t.key, label: t.label, court: t.key.split("-")[0]!.toUpperCase(), cases: count.get(t.key.split("-")[0]!.toUpperCase()) ?? 0 }))
    .sort((a, b) => b.cases - a.cases || a.key.localeCompare(b.key));
}
