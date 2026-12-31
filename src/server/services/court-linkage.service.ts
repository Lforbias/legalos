import { ESAJ_SYSTEM } from "@/lib/evolution-judicial-login";
import { REGIONAL_CONNECTOR_COURTS } from "@/lib/judicial/court-catalog";
import { db } from "@/lib/db/client";
import { evolutionJudicialLoginEnabled } from "@/lib/evolution-judicial-login";
import { lastRobotHeartbeat, ROBOT_DEAD_MS } from "@/server/job-runs";
import { UFS } from "@/lib/mni/tribunals";
import { EPROC_CASE_SYNC_COURTS, EPROC_PORTAL_TARGETS } from "@/lib/robots/eproc/targets";
import { isKzTarget } from "@/lib/robots/pje/kz-api";
import { PJE_TARGETS } from "@/lib/robots/pje/targets";
import { assertCan, type TenantContext } from "@/server/context";
import { caseVisibility, hiddenCaseRedactor } from "./case.service";
import { isEprocNotFound, isExpectedAbsence } from "./eproc-case-sync.service";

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
  if (seg === "9") return `TJM${UFS[tr - 1] ?? tr}`;
  if (seg === "7") return "STM";
  return null;
}

type Connector = { key: string; system: "pje" | "eproc"; degree: string; label: string };
const CONNECTORS = new Map<string, Connector[]>();
for (const t of PJE_TARGETS) {
  const code = t.key.split("-")[0]!.toUpperCase();
  if (!REGIONAL_CONNECTOR_COURTS.some((c) => c.code === code)) continue; // fora do recorte: não é oferecido
  CONNECTORS.set(code, [...(CONNECTORS.get(code) ?? []), { key: t.key, system: "pje", degree: t.key.endsWith("2g") ? "2" : "1", label: t.label }]);
}
for (const t of EPROC_PORTAL_TARGETS) CONNECTORS.set(t.courtCode, [...(CONNECTORS.get(t.courtCode) ?? []), { key: t.key, system: "eproc", degree: t.degree, label: t.label }]);

export type LinkTone = "ok" | "warning" | "error" | "neutral";
export type LinkCaseRow = { caseId: string; number: string; title: string; lastSyncAt: string | null; syncStatus: string | null; lastAttempt: { at: string; ok: boolean; reason: string } | null };
/**
 * O que o robô faz depois do login: "acervo" (PJe dos TRTs: botão de importar), "eproc" (busca os processos, também 1x por
 * dia), "login" (só confirma o acesso) ou "none" (sem robô).
 */
export type CourtAutomation = "acervo" | "eproc" | "login" | "none";
export type LinkAccessRow = { id: string; label: string; system: string; target: string; enabled: boolean; status: string; statusMessage: string | null; lastLoginAt: string | null; lastSyncAt: string | null; mine: boolean; ownerName: string };
export type LinkCourtRow = {
  court: string;
  cases: number;
  monitored: number;
  synced: number;
  syncedRecently: number;
  failed: number;
  never: number;
  /** Processos buscados alguma vez, mas sem atualização há mais de `staleDays`. */
  stale: number;
  /** Quantos dias sem busca fazem o dado contar como parado neste tribunal. */
  staleDays?: number;
  automation: CourtAutomation;
  /** Há teste de login ou importação em andamento. */
  inProgress: boolean;
  connectors: { system: string; degree: string; label: string }[];
  accesses: LinkAccessRow[];
  lastJob: { kind: string; status: string; message: string | null; at: string; queuedFor: number | null } | null;
  diagnosis: { tone: LinkTone; title: string; detail: string };
  problemCases: LinkCaseRow[];
};
export type LinkageOverview = { totals: { cases: number; withCnj: number; covered: number; synced: number; failed: number; never: number; withoutConnector: number }; courts: LinkCourtRow[]; workerStalled: boolean };

const RECENT_MS = 7 * 24 * 3600_000;
/** Onde o robô busca sozinho todo dia (PJe com acervo e eproc), 3 dias sem busca já é dado parado. */
const AUTO_STALE_DAYS = 3;
const STALL_MS = 15 * 60_000;

/** Traduz a mensagem técnica do robô para o motivo que o escritório entende. */
export function explainRobotMessage(message: string | null | undefined): string {
  // o prefixo do robô ("Login validado; a ... falhou:") não é motivo: sem tirá-lo, toda falha vira "login recusado"
  const m = (message ?? "").trim().replace(/^Login validado; a [^:]{0,80}falhou:\s*/i, "");
  if (!m) return "Sem detalhe registrado.";
  if (/conta bloquead|bloqueou a conta|bloqueio ou excesso/i.test(m)) return "O tribunal informou bloqueio da conta ou excesso de tentativas. Confira o acesso direto no portal antes de testar de novo.";
  if (/aguardar o resultado do processo|waitForFunction/i.test(m)) return "O processo não apareceu no tribunal no tempo de espera. Provavelmente não está neste sistema (ex.: ainda no e-SAJ ou físico) ou o número está diferente.";
  if (/n[aã]o (foi )?encontrad|nenhum processo|inexistente/i.test(m)) return "O tribunal informou que o processo não foi encontrado neste sistema.";
  if (/sigilo|segredo de justi/i.test(m)) return "Processo sigiloso: o tribunal não mostra para esta credencial.";
  if (/login|autentica|credencial|senha|certificado|2fa|dois fatores|c[oó]digo/i.test(m) && /recus|inv[aá]lid|falh|expir|negad/i.test(m)) return "O tribunal recusou o login (certificado, senha ou autenticador). Atualize a credencial e valide de novo.";
  if (/sess[aã]o/i.test(m) && /expir|caiu/i.test(m)) return "A sessão no tribunal expirou durante o trabalho; a próxima rodada faz login de novo.";
  // só sinais reais de bloqueio: a palavra "robô" aparece em quase toda mensagem do próprio LegalOS
  if (/captcha|anti-?rob[oô]|firewall|\b403\b|access denied|request blocked|bloqueou o acesso/i.test(m)) return "O tribunal bloqueou o acesso automatizado nesta rodada.";
  if (/net::|ECONN|ENOTFOUND|ETIMEDOUT|indispon|Timeout \d+ms/i.test(m)) return "O portal do tribunal não respondeu (fora do ar ou lento).";
  return m.length > 220 ? `${m.slice(0, 220)}…` : m;
}

type Result = { ok: boolean; message: string; at: string };

function resultsOf(value: unknown): Record<string, Result> {
  const results: Record<string, Result> = {};
  if (!value || typeof value !== "object") return results;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const r = v as Record<string, unknown>;
    results[k] = { ok: r.ok === true, message: typeof r.message === "string" ? r.message : "", at: typeof r.at === "string" ? r.at : "" };
  }
  return results;
}

/** Processos citados no resumo de um trabalho: o individual (`caseId`), o lote (`batchResults`) e o PJe (`caseResults`). */
function caseIdsOf(summary: unknown): { single: string | null; results: Record<string, Result> } {
  const s = summary && typeof summary === "object" && !Array.isArray(summary) ? (summary as Record<string, unknown>) : {};
  const pje = s.pjeAcervo && typeof s.pjeAcervo === "object" ? (s.pjeAcervo as Record<string, unknown>).caseResults : null;
  return { single: typeof s.caseId === "string" && s.caseId ? s.caseId : null, results: { ...resultsOf(pje), ...resultsOf(s.batchResults) } };
}

const accessCourt = (a: { system: string; target: string }) =>
  a.system === "pje" ? a.target.split("-")[0]!.toUpperCase()
    : a.system === ESAJ_SYSTEM ? "TJSP"
      : EPROC_PORTAL_TARGETS.find((t) => t.key === a.target)?.courtCode ?? a.target.split("-")[0]!.toUpperCase();

/** A consulta pública do e-SAJ é só complementar: sozinha não conta como processo sincronizado nem coberto. */
const ESAJ_SOURCE = "TJSP:ESAJ";

/** Última busca bem-sucedida por processo: recibos que não falharam (sem os do e-SAJ). */
async function lastGoodSync(organizationId: string, caseIds: string[] | null): Promise<Map<string, Date>> {
  const syncs = await db.courtSync.groupBy({ by: ["caseId"], where: { organizationId, status: { not: "failed" }, source: { not: ESAJ_SOURCE }, ...(caseIds ? { caseId: { in: caseIds } } : {}) }, _max: { retrievedAt: true } });
  const out = new Map<string, Date>();
  for (const s of syncs) if (s._max.retrievedAt) out.set(s.caseId, s._max.retrievedAt);
  return out;
}

type LastJob = { accessId: string; kind: string; status: string; message: string | null; caseId: string | null; batchResults: unknown; createdAt: Date; startedAt: Date | null; finishedAt: Date | null; runAfter: Date };

export async function linkageOverview(ctx: TenantContext, now: Date = new Date()): Promise<LinkageOverview> {
  assertCan(ctx, "integrations:manage");
  const org = ctx.organizationId;
  const since = new Date(now.getTime() - 30 * 24 * 3600_000);
  const [cases, accesses, lastSync, latestSyncs, lastJobs, attemptJobs, { hidden, redact }] = await Promise.all([
    db.case.findMany({ where: { organizationId: org, deletedAt: null, status: { notIn: ["CLOSED", "ARCHIVED"] }, ...caseVisibility(ctx) }, select: { id: true, number: true, title: true, courtMonitoring: true } }),
    db.portalAccess.findMany({ where: { organizationId: org }, select: { id: true, label: true, system: true, target: true, enabled: true, status: true, statusMessage: true, lastLoginAt: true, lastSyncAt: true, userId: true, user: { select: { name: true } } } }),
    lastGoodSync(org, null),
    db.courtSync.findMany({ where: { organizationId: org, source: { not: ESAJ_SOURCE } }, orderBy: { retrievedAt: "desc" }, distinct: ["caseId"], select: { caseId: true, status: true, retrievedAt: true } }),
    // o último trabalho de CADA acesso (um limite global escondia as falhas de quem roda menos)
    db.$queryRaw<LastJob[]>`
      SELECT DISTINCT ON (access_id) access_id AS "accessId", kind, status, message, summary->>'caseId' AS "caseId", summary->'batchResults' AS "batchResults",
             created_at AS "createdAt", started_at AS "startedAt", finished_at AS "finishedAt", run_after AS "runAfter"
      FROM robot_jobs WHERE organization_id = ${org}::uuid ORDER BY access_id, created_at DESC`,
    // um lote em fatias fica "na fila" entre uma parte e outra: o que ele já leu também conta
    db.$queryRaw<{ accessId: string; kind: string; status: string; message: string | null; summary: unknown; createdAt: Date; finishedAt: Date | null }[]>`
      SELECT access_id AS "accessId", kind, status, message, summary - 'terminalEvents' AS summary, created_at AS "createdAt", finished_at AS "finishedAt"
      FROM robot_jobs WHERE organization_id = ${org}::uuid AND created_at >= ${since} AND (status NOT IN ('QUEUED', 'RUNNING') OR summary->'batchResults' IS NOT NULL)
        AND (kind = 'SYNC_CASE' OR summary->'pjeAcervo'->'caseResults' IS NOT NULL)
      ORDER BY created_at DESC`,
    // Mensagens do robô podem citar o número de um processo sigiloso que esta pessoa não vê.
    hiddenCaseRedactor(ctx),
  ]);
  const latestSync = new Map(latestSyncs.map((s) => [s.caseId, s]));
  // última tentativa do robô por processo
  const attempt = new Map<string, { at: string; ok: boolean; reason: string; notFound?: boolean }>();
  const numberOf = new Map(cases.map((c) => [c.id, c.number]));
  const degreeOf = new Map(accesses.map((a) => [a.id, EPROC_PORTAL_TARGETS.find((t) => t.key === a.target)?.degree]));
  const note = (caseId: string, degree: string | undefined, at: string, ok: boolean, message: string | null) => {
    // "não encontrado" num grau onde o processo não precisa estar não diz nada sobre ele
    if (isExpectedAbsence(degree, numberOf.get(caseId), message)) return;
    const prev = attempt.get(caseId);
    if (!prev || at > prev.at) attempt.set(caseId, { at, ok, reason: ok ? "Sincronizado." : explainRobotMessage(redact(message)), notFound: isEprocNotFound(message) });
  };
  for (const j of attemptJobs) {
    const at = (j.finishedAt ?? j.createdAt).toISOString();
    const ids = caseIdsOf(j.summary);
    const degree = degreeOf.get(j.accessId);
    for (const [cid, r] of Object.entries(ids.results)) note(cid, degree, r.at || at, r.ok, r.message);
    if (j.kind === "SYNC_CASE" && ids.single) note(ids.single, degree, at, j.status === "DONE" && !/falhou|failed/i.test(j.message ?? ""), j.message);
  }
  const lastJobOf = new Map(lastJobs.map((j) => [j.accessId, j]));
  // robô sem sinal de vida (só importa para quem tem acesso ligado)
  const beat = evolutionJudicialLoginEnabled(org) && accesses.some((a) => a.enabled) ? await lastRobotHeartbeat() : null;
  let workerStalled = Boolean(beat && now.getTime() - beat.getTime() > ROBOT_DEAD_MS);

  const byCourt = new Map<string, typeof cases>();
  let withCnj = 0;
  for (const c of cases) {
    const code = courtCodeOfCnj(c.number);
    if (!code) continue;
    withCnj++;
    byCourt.set(code, [...(byCourt.get(code) ?? []), c]);
  }
  for (const a of accesses) if (!byCourt.has(accessCourt(a))) byCourt.set(accessCourt(a), []);

  const hours = (ms: number) => (ms < 3600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${Math.round(ms / 3600_000)} h`);
  const queuedFor = (j: LastJob) => (j.status === "QUEUED" && j.runAfter.getTime() < now.getTime() ? now.getTime() - j.runAfter.getTime() : null);

  const rows: LinkCourtRow[] = [];
  for (const [court, list] of byCourt) {
    const connectors = CONNECTORS.get(court) ?? [];
    const automation: CourtAutomation = !connectors.length ? "none"
      : connectors.some((x) => x.system === "pje" && isKzTarget(x.key)) ? "acervo"
        : connectors.some((x) => x.system === "eproc") && EPROC_CASE_SYNC_COURTS.has(court) ? "eproc" : "login";
    const staleDays = automation === "acervo" || automation === "eproc" ? AUTO_STALE_DAYS : RECENT_MS / 86_400_000;
    const recentCut = now.getTime() - staleDays * 86_400_000;
    let lastGood: Date | null = null;
    const acc = accesses.filter((a) => accessCourt(a) === court);
    const monitored = list.filter((c) => c.courtMonitoring);
    let synced = 0, syncedRecently = 0, failed = 0, never = 0, stale = 0;
    const problems: LinkCaseRow[] = [];
    for (const c of monitored) {
      const good = lastSync.get(c.id) ?? null;
      const receipt = latestSync.get(c.id) ?? null;
      let at = attempt.get(c.id) ?? null;
      // recibo com falha mais novo que a tentativa conhecida; e sucesso posterior (ex.: consulta pública) apaga a falha
      if (receipt?.status === "failed" && !(at && at.at > receipt.retrievedAt.toISOString()) && !(good && good > receipt.retrievedAt)) at = { at: receipt.retrievedAt.toISOString(), ok: false, reason: "A última sincronização falhou." };
      // não encontrado num grau, mas já trazido (pelo outro grau ou antes): não é falha
      const isFailed = Boolean(at && !at.ok && !(good && (at.notFound || good.toISOString() > at.at)));
      const isStale = Boolean(good && good.getTime() < recentCut);
      if (good && !(lastGood && lastGood >= good)) lastGood = good;
      if (good) { synced++; if (!isStale) syncedRecently++; }
      if (isFailed) failed++;
      else if (isStale) stale++;
      if (!good && !at) never++;
      if (isFailed || isStale || !good) problems.push({ caseId: c.id, number: c.number ?? "", title: c.title, lastSyncAt: good?.toISOString() ?? null, syncStatus: receipt?.status ?? null, lastAttempt: at });
    }

    const on = acc.filter((a) => a.enabled);
    // o e-SAJ só testa o login: não conta como tribunal ligado nem decide o estado do tribunal
    const working = on.filter((a) => a.system !== ESAJ_SYSTEM);
    const connected = working.filter((a) => a.status === "CONNECTED");
    const busy = working.filter((a) => ["PENDING", "CONNECTING", "SYNCING"].includes(a.status));
    const broken = working.filter((a) => ["NEEDS_ACTION", "ERROR"].includes(a.status));
    // o robô parado é global: um trabalho do e-SAJ preso também o denuncia
    if (on.some((a) => { const j = lastJobOf.get(a.id); return j && (queuedFor(j) ?? 0) > STALL_MS; })) workerStalled = true;
    const jobsOn = working.flatMap((a) => { const j = lastJobOf.get(a.id); return j ? [{ a, j }] : []; }).sort((x, y) => y.j.createdAt.getTime() - x.j.createdAt.getTime());
    const stalled = jobsOn.map((x) => queuedFor(x.j) ?? 0).reduce((m, v) => Math.max(m, v), 0);
    // lote do 2º grau em que ninguém tinha recurso (registros antigos) não é rodada com falha
    const onlyAbsences = (j: LastJob) => {
      const results = Object.entries(resultsOf(j.batchResults));
      return results.length > 0 && /nenhum dos \d+ processo/i.test(j.message ?? "") && results.every(([id, r]) => r.ok || isExpectedAbsence(degreeOf.get(j.accessId), numberOf.get(id), r.message));
    };
    const failedJob = jobsOn.find((x) => x.j.status === "FAILED" && !onlyAbsences(x.j)) ?? null;
    const waiting = jobsOn.find((x) => x.j.status === "WAITING_PERSON") ?? null;
    const anyJob = acc.flatMap((a) => lastJobOf.get(a.id) ?? []).sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime())[0] ?? null;
    const messageOf = (j: LastJob) => (j.caseId && hidden.includes(j.caseId) ? "Processo restrito." : redact(j.message));
    const lastJob = anyJob ? { kind: anyJob.kind, status: anyJob.status, message: messageOf(anyJob), at: (anyJob.finishedAt ?? anyJob.startedAt ?? anyJob.createdAt).toISOString(), queuedFor: queuedFor(anyJob) } : null;
    const who = (a: { label: string }) => (working.length > 1 ? `${a.label}: ` : "");

    const connectHint = "Ligue na aba “Acessos e credenciais”.";
    const howToFetch = automation === "acervo" ? "Use “Importar e sincronizar acervo” na aba “Acessos e credenciais”."
      : automation === "eproc" ? "A busca automática roda uma vez por dia neste tribunal."
        : "Neste tribunal o robô só confirma o login; acompanhe os processos pelo Diário.";

    const since = lastGood ? now.getTime() - lastGood.getTime() : null;
    const lastOk = since === null ? "" : ` Última busca com sucesso há ${since < 48 * 3600_000 ? hours(since) : `${Math.floor(since / 86_400_000)} dias`}.`;
    let diagnosis: LinkCourtRow["diagnosis"];
    if (!connectors.length) diagnosis = { tone: "neutral", title: "Sem robô para este tribunal", detail: "Os processos daqui são acompanhados só pelas publicações do Diário (DJEN). Não há conector automático para este tribunal ainda." };
    else if (!acc.some((a) => a.system !== ESAJ_SYSTEM)) diagnosis = { tone: "warning", title: "Tribunal não ligado", detail: `Há conector (${[...new Set(connectors.map((x) => x.system === "pje" ? "PJe" : "eproc"))].join(" e ")}), mas o escritório não ligou o acesso. ${connectHint}` };
    else if (!working.length) diagnosis = { tone: "warning", title: "Acesso desligado", detail: "O acesso existe mas está desligado; o robô não trabalha neste tribunal." };
    else if (stalled > STALL_MS) diagnosis = { tone: "error", title: `Na fila há ${hours(stalled)}`, detail: "O trabalho foi pedido mas o robô do servidor não começou. O serviço do robô (worker) pode estar parado ou ocupado com outro tribunal." };
    else if (broken.length) diagnosis = { tone: "error", title: connected.length || busy.length ? "Um dos acessos falhou" : "Login não validado", detail: `${who(broken[0]!)}${explainRobotMessage(redact(broken[0]!.statusMessage ?? lastJobOf.get(broken[0]!.id)?.message ?? null))}` };
    else if (failedJob && !["QUEUED", "RUNNING"].includes(failedJob.j.status)) {
      const msg = failedJob.j.message ?? "";
      const title = /^Login validado; a sincroniza[cç][aã]o do processo falhou/i.test(msg) ? "Login ok, mas a busca do processo falhou" : /^Login validado; a importa[cç][aã]o do acervo falhou/i.test(msg) ? "Login ok, mas a leitura do acervo falhou" : "Última rodada falhou";
      diagnosis = { tone: "error", title, detail: `${who(failedJob.a)}${explainRobotMessage(messageOf(failedJob.j))}` };
    }
    else if (waiting) diagnosis = { tone: "warning", title: "Esperando uma pessoa", detail: `${who(waiting.a)}${messageOf(waiting.j) ?? "O tribunal pediu uma ação manual (ex.: código ou confirmação)."}` };
    else if (busy.length) diagnosis = busy.some((a) => a.status === "SYNCING")
      ? { tone: "neutral", title: "Buscando processos", detail: "O robô está trazendo os processos. Pode sair desta tela." }
      : { tone: "neutral", title: "Testando o acesso", detail: "O teste de login está na fila ou em andamento. Leva alguns minutos." };
    else if (!connected.length) diagnosis = { tone: "error", title: "Login não validado", detail: explainRobotMessage(redact(working[0]?.statusMessage ?? null)) };
    else if (!monitored.length) diagnosis = { tone: "neutral", title: "Ligado, sem processos", detail: "O acesso funciona, mas não há processo ativo deste tribunal para acompanhar." };
    else if (never === monitored.length) diagnosis = { tone: "warning", title: "Nenhum processo sincronizado ainda", detail: `O login funciona, mas nenhum dos ${monitored.length} processo(s) foi buscado no tribunal. ${howToFetch}` };
    else if (failed || never) diagnosis = { tone: "warning", title: `${failed + never} processo(s) sem vínculo`, detail: `${failed} falharam na última tentativa e ${never} nunca foram buscados. Veja a lista abaixo.` };
    else if (stale) diagnosis = { tone: "warning", title: "Dados parados", detail: `${stale} de ${monitored.length} processo(s) sem atualização há mais de ${staleDays} dias.${lastOk} ${howToFetch}` };
    else diagnosis = { tone: "ok", title: "Vinculação funcionando", detail: `${syncedRecently} de ${monitored.length} processo(s) atualizados nos últimos ${staleDays} dias.${lastOk}` };

    rows.push({
      court, cases: list.length, monitored: monitored.length, synced, syncedRecently, failed, never, stale, staleDays, automation, inProgress: busy.length > 0,
      connectors: connectors.map((x) => ({ system: x.system, degree: x.degree, label: x.label })),
      accesses: acc.map((a) => ({ id: a.id, label: a.label, system: a.system, target: a.target, enabled: a.enabled, status: a.status, statusMessage: redact(a.statusMessage), lastLoginAt: a.lastLoginAt?.toISOString() ?? null, lastSyncAt: a.lastSyncAt?.toISOString() ?? null, mine: a.userId === ctx.userId, ownerName: a.user.name })),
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
export type CoverageOverview = {
  total: number; covered: number;
  /** Listas limitadas a 200 itens; os totais abaixo são os verdadeiros. */
  uncovered: CaseCoverage[]; stale: CaseCoverage[]; uncoveredTotal: number; staleTotal: number;
  /** Processos sem nenhuma fonte, por sigla do tribunal (conta todos, não só os 200 listados). */
  uncoveredByCourt: Record<string, number>;
  /** True quando há monitoramento ligado e todos já rodaram com sucesso nas últimas 36 h. */
  djenHealthy: boolean; djenMonitors: number; djenStalled: string[];
  /** Processos judiciais acompanhados sem número CNJ válido: nenhum tribunal consegue ser consultado por eles. */
  withoutNumber: { caseId: string; number: string | null; title: string }[]; withoutNumberTotal: number;
  /** Criados há menos de 36 h e ainda sem a primeira busca: não estão parados, mas ainda não cobrem nada. */
  djenPending: string[];
};

type Monitor = { id: string; label: string; kind: string; clientId: string | null; courts: string[]; oab: string | null; healthy: boolean; pending: boolean };
/** O que liga um processo a um monitoramento: publicação já capturada por ele, quem atua no processo e o cliente. */
type CaseDjen = { captured: Set<string>; memberOabs: string[]; clientIds: Set<string> };

type CoverageInput = {
  c: { id: string; number: string | null; title: string; createdAt: Date };
  lastSync: Date | null; lastNotice: Date | null; lastMovement: Date | null; lastDjen: Date | null;
  connectedCourts: Set<string>; monitors: Monitor[]; link: CaseDjen; now: Date;
};

/** Mesma inscrição, com ou sem zero à esquerda ou pontuação (o cadastro inicial não normaliza). */
const oabKey = (uf: string | null, number: string) => `${(uf ?? "").trim().toUpperCase()} ${number.replace(/\D/g, "").replace(/^0+/, "")}`;

/** O Diário só cobre um processo quando há um monitoramento que de fato o alcança. */
function djenCoverage(court: string | null, monitors: Monitor[], link: CaseDjen): { ok: boolean; problem: string } {
  if (!monitors.length) return { ok: false, problem: "Nenhum monitoramento do DJEN cadastrado." };
  const inScope = monitors.filter((m) => !m.courts.length || (court !== null && m.courts.some((c) => c.toUpperCase() === court)));
  if (!inScope.length) return { ok: false, problem: `Nenhum monitoramento do DJEN abrange ${court ?? "este processo"}.` };
  const linked = inScope.filter((m) => link.captured.has(m.id) || (m.oab !== null && link.memberOabs.includes(m.oab)) || (m.clientId !== null && link.clientIds.has(m.clientId)));
  const stalled = (list: Monitor[]) => list.map((m) => m.label).join(", ");
  const notRunning = (list: Monitor[], subject: string) => list.every((m) => m.pending)
    ? `${subject} (${stalled(list)}) ainda não fez a primeira busca.`
    : `${subject} (${stalled(list.filter((m) => !m.pending))}) não roda com sucesso há mais de 36 h.`;
  if (linked.length) return linked.some((m) => m.healthy) ? { ok: true, problem: "" } : { ok: false, problem: notRunning(linked, "O monitoramento deste processo") };
  if (link.memberOabs.length) return { ok: false, problem: `A OAB de quem atua neste processo (${link.memberOabs.join(", ")}) não está sendo monitorada.` };
  const byOab = inScope.filter((m) => m.kind === "OAB");
  if (!byOab.length) return { ok: false, problem: "Os monitoramentos por nome ou documento só cobrem o cliente monitorado; cadastre a OAB de quem atua." };
  // sem saber qual OAB atua no processo, só há garantia se todas estiverem rodando
  const down = byOab.filter((m) => !m.healthy);
  return down.length ? { ok: false, problem: notRunning(down, "O monitoramento do DJEN") } : { ok: true, problem: "" };
}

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
  const djen = djenCoverage(court, i.monitors, i.link);
  const diario: CoverageSource = {
    key: "diario", label: "Diário (DJEN)", ok: djen.ok,
    detail: !djen.ok ? djen.problem : i.lastDjen ? `Monitorando; última publicação deste processo há ${ago(i.lastDjen)}.` : "Monitorando pela OAB/nome; nenhuma publicação deste processo ainda.",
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

async function coverageInputs(ctx: TenantContext, caseIds: string[] | null, now: Date) {
  const organizationId = ctx.organizationId;
  const byCase = caseIds ? { caseId: { in: caseIds } } : {};
  const caseWhere = { organizationId, deletedAt: null, status: { notIn: ["CLOSED" as const, "ARCHIVED" as const] }, courtMonitoring: true, number: { not: null }, ...(caseIds ? { id: { in: caseIds } } : {}), ...caseVisibility(ctx) };
  const [cases, sync, notices, djenNotices, movements, accesses, monitors, professionals, captured, members, parties] = await Promise.all([
    db.case.findMany({ where: caseWhere, select: { id: true, number: true, title: true, createdAt: true } }),
    lastGoodSync(organizationId, caseIds),
    db.courtNotice.groupBy({ by: ["caseId"], where: { organizationId, deletedAt: null, caseId: caseIds ? { in: caseIds } : { not: null } }, _max: { createdAt: true } }),
    db.courtNotice.groupBy({ by: ["caseId"], where: { organizationId, deletedAt: null, sourceSystem: "djen", caseId: caseIds ? { in: caseIds } : { not: null } }, _max: { createdAt: true } }),
    db.caseEvent.groupBy({ by: ["caseId"], where: { organizationId, kind: "COURT_MOVEMENT", ...byCase }, _max: { occurredAt: true } }),
    db.portalAccess.findMany({ where: { organizationId, enabled: true, status: { in: ["CONNECTED", "SYNCING"] }, system: { not: ESAJ_SYSTEM } }, select: { system: true, target: true } }),
    db.djenMonitor.findMany({ where: { organizationId, enabled: true }, select: { id: true, label: true, kind: true, clientId: true, courts: true, oabNumber: true, oabUf: true, lastSuccessAt: true, createdAt: true } }),
    db.professionalIdentity.findMany({ where: { organizationId, active: true, userId: { not: null } }, select: { userId: true, oabNumber: true, oabUf: true } }),
    db.courtNotice.groupBy({ by: ["caseId", "monitorId"], where: { organizationId, deletedAt: null, monitorId: { not: null }, caseId: caseIds ? { in: caseIds } : { not: null } } }),
    db.caseMember.findMany({ where: { organizationId, ...byCase }, select: { caseId: true, userId: true } }),
    db.caseParty.findMany({ where: { organizationId, clientId: { not: null }, ...byCase }, select: { caseId: true, clientId: true } }),
  ]);
  const m = <T extends { caseId: string | null }>(rows: T[], pick: (r: T) => Date | null | undefined) => new Map(rows.filter((r) => r.caseId).map((r) => [r.caseId!, pick(r) ?? null]));
  const connectedCourts = new Set(accesses.map(accessCourt));
  const links = new Map<string, CaseDjen>();
  const linkOf = (caseId: string) => links.get(caseId) ?? links.set(caseId, { captured: new Set(), memberOabs: [], clientIds: new Set() }).get(caseId)!;
  for (const n of captured) linkOf(n.caseId!).captured.add(n.monitorId!);
  for (const p of parties) linkOf(p.caseId).clientIds.add(p.clientId!);
  const oabsOf = new Map<string, string[]>();
  for (const p of professionals) oabsOf.set(p.userId!, [...(oabsOf.get(p.userId!) ?? []), oabKey(p.oabUf, p.oabNumber)]);
  for (const mb of members) linkOf(mb.caseId).memberOabs.push(...(oabsOf.get(mb.userId) ?? []));
  const djen: Monitor[] = monitors.map((x) => ({ id: x.id, label: x.label, kind: x.kind, clientId: x.clientId, courts: x.courts, oab: x.kind === "OAB" && x.oabNumber ? oabKey(x.oabUf, x.oabNumber) : null, healthy: Boolean(x.lastSuccessAt && now.getTime() - x.lastSuccessAt.getTime() <= DJEN_HEALTHY_MS), pending: !x.lastSuccessAt && now.getTime() - x.createdAt.getTime() <= DJEN_HEALTHY_MS }));
  const compute = (c: (typeof cases)[number]) => computeCoverage({ c, lastSync: sync.get(c.id) ?? null, lastNotice: noticeAt.get(c.id) ?? null, lastMovement: movAt.get(c.id) ?? null, lastDjen: djenAt.get(c.id) ?? null, connectedCourts, monitors: djen, link: linkOf(c.id), now });
  const noticeAt = m(notices, (r) => r._max.createdAt), djenAt = m(djenNotices, (r) => r._max.createdAt), movAt = m(movements, (r) => r._max.occurredAt);
  return { cases, compute, monitors: djen };
}

export async function coverageOverview(ctx: TenantContext, now: Date = new Date()): Promise<CoverageOverview> {
  assertCan(ctx, "integrations:manage");
  const d = await coverageInputs(ctx, null, now);
  const judicial = await db.case.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, status: { notIn: ["CLOSED", "ARCHIVED"] }, nature: "JUDICIAL", courtMonitoring: true, ...caseVisibility(ctx) }, select: { id: true, number: true, title: true } });
  const withoutNumber = judicial.filter((c) => !courtCodeOfCnj(c.number)).map((c) => ({ caseId: c.id, number: c.number, title: c.title }));
  const all = d.cases.map(d.compute);
  const uncovered = all.filter((x) => !x.covered);
  const stale = all.filter((x) => x.stale).sort((a, b) => (a.lastNewsAt ?? "").localeCompare(b.lastNewsAt ?? ""));
  const stalled = d.monitors.filter((x) => !x.healthy && !x.pending).map((x) => x.label);
  return {
    withoutNumber: withoutNumber.slice(0, 200),
    withoutNumberTotal: withoutNumber.length,
    total: all.length,
    covered: all.length - uncovered.length,
    uncovered: uncovered.slice(0, 200),
    stale: stale.slice(0, 200),
    uncoveredTotal: uncovered.length,
    uncoveredByCourt: uncovered.reduce<Record<string, number>>((out, c) => (c.court ? { ...out, [c.court]: (out[c.court] ?? 0) + 1 } : out), {}),
    staleTotal: stale.length,
    djenHealthy: d.monitors.length > 0 && d.monitors.every((x) => x.healthy),
    djenMonitors: d.monitors.length,
    djenStalled: stalled,
    djenPending: d.monitors.filter((x) => x.pending).map((x) => x.label),
  };
}

/** Cobertura de um processo (tela do processo). Só leitura; respeita quem pode ver o processo. */
export async function caseCoverage(ctx: TenantContext, caseId: string, now: Date = new Date()): Promise<CaseCoverage | null> {
  assertCan(ctx, "cases:read");
  const d = await coverageInputs(ctx, [caseId], now);
  const c = d.cases[0];
  return c ? d.compute(c) : null;
}

/* ───────────── Ligar de uma vez os PJe onde o escritório tem processos ───────────── */

export type RecommendedPjeTarget = { key: string; label: string; court: string; cases: number };

/** Tribunais PJe (do recorte regional) onde o escritório tem processos monitorados e esta pessoa ainda não ligou o acesso. */
export async function recommendedPjeTargets(ctx: TenantContext): Promise<RecommendedPjeTarget[]> {
  assertCan(ctx, "integrations:manage");
  const { isRegionalPjeTarget } = await import("./portal-access.service");
  const [cases, mine] = await Promise.all([
    db.case.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, status: { notIn: ["CLOSED", "ARCHIVED"] }, courtMonitoring: true, number: { not: null }, ...caseVisibility(ctx) }, select: { number: true }, take: 5000 }),
    db.portalAccess.findMany({ where: { organizationId: ctx.organizationId, userId: ctx.userId, system: "pje" }, select: { target: true } }),
  ]);
  const count = new Map<string, number>();
  for (const c of cases) { const k = courtCodeOfCnj(c.number); if (k) count.set(k, (count.get(k) ?? 0) + 1); }
  const have = new Set(mine.map((m) => m.target));
  return PJE_TARGETS.filter((t) => isRegionalPjeTarget(t) && !have.has(t.key) && count.has(t.key.split("-")[0]!.toUpperCase()))
    .map((t) => ({ key: t.key, label: t.label, court: t.key.split("-")[0]!.toUpperCase(), cases: count.get(t.key.split("-")[0]!.toUpperCase()) ?? 0 }))
    .sort((a, b) => b.cases - a.cases || a.key.localeCompare(b.key));
}
