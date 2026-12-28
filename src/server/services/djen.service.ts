import { db } from "@/lib/db/client";
import { addDays, diffDays, todayYmd, ymdToDate, dateToYmd } from "@/lib/dates/ymd";
import { CLIENT_MONITOR_INTERVAL_MS, DJEN_PAGE_SIZE, defaultHttp, djenBase, djenHasNext, djenSleep, type DjenHttp, type DjenRef } from "@/lib/djen/client";
import { createDjenAdapter } from "@/lib/djen/adapter";
import { djenHeader, sourceKeyOf } from "@/lib/judicial/communication";
import type { EvidenceEnvironment, OperationFailure } from "@/lib/judicial/contracts";
import { coverageLevelOf, isLocalOrFakeUrl, type CoverageLevel } from "@/lib/judicial/evidence";
import { UFS } from "@/lib/mni/tribunals";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { formatCnpj, formatCpf, isValidCnpj, isValidCpf, onlyDigits } from "@/lib/validation/br-documents";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertMfaEnabled } from "./mfa.service";
import { isUniqueViolation } from "./db-errors";
import { assignNoticeToTeam } from "./inbox-flow.service";
import { assignNotice } from "./notice.service";
import { notify } from "./notification.service";
import { closeCentralNotices } from "./central-judicial.service";
import { resolveTenantContext } from "./tenant.service";
import { ingestCommunication } from "@/server/judicial/communication-ingest";
import { recordEvidence } from "@/server/judicial/evidence.service";
import { ensureProfessional } from "@/server/judicial/professional.service";
import { finishRun, heartbeat, recoverInterruptedRuns, startRun, type RunTrigger } from "@/server/judicial/sync-engine";

/**
 * Box 3.0: o DJEN (Diário de Justiça Eletrônico Nacional, CNJ) é fonte pública — consulta por OAB/UF, sem
 * certificado, sem sessão autenticada em tribunal — e por isso também NÃO depende de `BOX_AVAILABLE`, que
 * permanece reservado ao Box autenticado (PJe/eproc, certificados, sessões) e segue retirado. O motor de
 * sincronização abaixo (trava por execução, checkpoint por página, evidência por operação) já é o padrão de
 * orquestração única do Box 3.0: grava evidência via `recordEvidence` a cada página/resultado real, nunca
 * marca sucesso de janela parcial como completa, e distingue transporte injetado/local (SIMULATED) de
 * resposta real do DJEN (PRODUCTION). Mantido no formato de chamadas diretas a `recordEvidence` (em vez do
 * `runCapability` usado pelo DataJud) porque esta sincronização grava várias evidências por execução
 * (checkAvailability na primeira página, listNotices por página/falha, listNotices final) dentro do mesmo
 * laço com checkpoint — refatorar para uma única chamada de `runCapability` encobriria esse detalhamento
 * sem necessidade; o ponto de centralização real é `recordEvidence`, usado por ambos.
 */
export type MonitorKind = "OAB" | "NAME" | "DOCUMENT";
export type MonitorRow = { id: string; label: string; oabNumber: string | null; oabUf: string | null; kind: string; searchTerm: string | null; personType: string | null; requireTerms: string[]; excludeTerms: string[]; courts: string[]; recipientIds: string[]; autoDiscardDuplicates: boolean; enabled: boolean; lastSyncAt: Date | null; lastStatus: string | null; lastMessage: string | null; defaultAssigneeId: string | null; defaultTeamId: string | null; professionalId: string | null; lastSuccessAt: Date | null; lastCaptureAt: Date | null; firstVerifiedAt: Date | null };

/** Já existe uma sincronização desta fonte em andamento (trava). Não é falha da fonte: não altera o estado do monitoramento. */
export class SyncBusyError extends ConflictError {
  constructor() {
    super("Já existe uma sincronização desta OAB em andamento. Aguarde alguns instantes.");
    this.name = "SyncBusyError";
  }
}

/** A fonte respondeu com falha (com o código, para a tela explicar em linguagem simples). */
export class SyncFailedError extends ConflictError {
  constructor(message: string, public readonly failureCode: string) {
    super(message);
    this.name = "SyncFailedError";
  }
}

// o Diário recebe itens com data retroativa: reler uma semana (a chave por id oficial impede duplicar)
const OVERLAP_DAYS = 7;
const FIRST_SYNC_DAYS = 7;
const MAX_DAYS = 30;

function assertCanManagePublications(ctx: TenantContext) {
  if (!can(ctx, "integrations:manage") && !can(ctx, "cases:write")) throw new ForbiddenError();
}

export async function listMonitors(ctx: TenantContext): Promise<MonitorRow[]> {
  assertCanManagePublications(ctx);
  return db.djenMonitor.findMany({ where: { organizationId: ctx.organizationId }, orderBy: { createdAt: "asc" }, select: { id: true, label: true, oabNumber: true, oabUf: true, kind: true, searchTerm: true, personType: true, requireTerms: true, excludeTerms: true, courts: true, recipientIds: true, autoDiscardDuplicates: true, enabled: true, lastSyncAt: true, lastStatus: true, lastMessage: true, defaultAssigneeId: true, defaultTeamId: true, professionalId: true, lastSuccessAt: true, lastCaptureAt: true, firstVerifiedAt: true } });
}

export type CreateMonitorInput =
  | { kind?: "OAB"; label: string; oabNumber: string; oabUf: string }
  | { kind: "NAME"; label: string; term: string; personType: "PF" | "PJ" }
  | { kind: "DOCUMENT"; label: string; term: string };

/** Termo de busca por texto: nome (3+ letras, sem curingas) ou CPF/CNPJ válido, no formato em que aparece no teor. */
export function normalizeSearchTerm(kind: "NAME" | "DOCUMENT", raw: string): string {
  if (kind === "DOCUMENT") {
    const d = onlyDigits(raw);
    if (d.length === 11 && isValidCpf(d)) return formatCpf(d);
    if (d.length === 14 && isValidCnpj(d)) return formatCnpj(d);
    throw new ValidationError("Informe um CPF ou CNPJ válido.", { term: ["CPF ou CNPJ inválido."] });
  }
  const t = raw.replace(/\s+/g, " ").trim();
  if (t.length < 5 || t.length > 120 || t.split(" ").length < 2) throw new ValidationError("Informe o nome completo (nome e sobrenome, como aparece nas publicações).", { term: ["Nome completo, com sobrenome."] });
  return t.toUpperCase();
}

export async function createMonitor(ctx: TenantContext, input: CreateMonitorInput) {
  assertCanManagePublications(ctx);
  const label = input.label.trim();
  if (label.length < 2 || label.length > 80) throw new ValidationError("Dê um nome ao monitoramento (2 a 80 caracteres).", { label: ["Nome inválido."] });
  if (input.kind === "NAME" || input.kind === "DOCUMENT") {
    const searchTerm = normalizeSearchTerm(input.kind, input.term);
    const personType = input.kind === "NAME" ? (input.personType === "PJ" ? "PJ" : "PF") : onlyDigits(searchTerm).length === 14 ? "PJ" : "PF";
    const dup = await db.djenMonitor.findFirst({ where: { organizationId: ctx.organizationId, kind: input.kind, searchTerm: { equals: searchTerm, mode: "insensitive" } }, select: { id: true } });
    if (dup) throw new ValidationError("Esse nome/documento já está sendo monitorado.", { term: ["Já monitorado."] });
    try {
      const m = await db.djenMonitor.create({ data: { organizationId: ctx.organizationId, label, kind: input.kind, searchTerm, personType, recipientIds: [ctx.userId], createdById: ctx.userId }, select: { id: true } });
      await audit({ action: "djen.monitor_create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "djen_monitor", resourceId: m.id, metadata: { kind: input.kind, personType }, meta: ctx.meta });
      return m;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ValidationError("Esse nome/documento já está sendo monitorado.", { term: ["Já monitorado."] });
      throw e;
    }
  }
  const oabNumber = onlyDigits(input.oabNumber).replace(/^0+/, "");
  if (!/^[0-9]{1,7}$/.test(oabNumber)) throw new ValidationError("Informe o número da OAB (somente dígitos, até 7).", { oabNumber: ["Número inválido."] });
  const oabUf = input.oabUf.trim().toUpperCase();
  if (!UFS.includes(oabUf)) throw new ValidationError("Selecione a seccional (UF) da OAB.", { oabUf: ["UF inválida."] });
  try {
    const prof = await ensureProfessional(ctx.organizationId, { name: label, oabNumber, oabUf }, ctx.userId);
    const m = await db.djenMonitor.create({ data: { organizationId: ctx.organizationId, label, oabNumber, oabUf, recipientIds: [ctx.userId], createdById: ctx.userId, professionalId: prof.id }, select: { id: true } });
    await audit({ action: "djen.monitor_create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "djen_monitor", resourceId: m.id, metadata: { oabUf }, meta: ctx.meta });
    return m;
  } catch (e) {
    if (isUniqueViolation(e)) throw new ValidationError("Essa OAB já está sendo monitorada.", { oabNumber: ["Essa OAB já está sendo monitorada."] });
    throw e;
  }
}

const cleanTerms = (list: string[]) => {
  const out: string[] = [];
  for (const raw of list) {
    const t = raw.replace(/\s+/g, " ").trim().slice(0, 60);
    if (t.length >= 2 && !out.some((x) => fold(x) === fold(t))) out.push(t);
  }
  return out.slice(0, 10);
};

/** Sem acento e em minúsculas: a comparação com o teor não depende de grafia. */
export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ");

/** Filtro contra homônimos: todas as palavras exigidas aparecem no teor e nenhuma das excluídas. */
export function passesTermFilter(text: string, require: string[], exclude: string[]): boolean {
  const t = fold(text);
  return require.every((w) => t.includes(fold(w))) && !exclude.some((w) => t.includes(fold(w)));
}

export type MonitorSettings = { requireTerms: string[]; excludeTerms: string[]; courts: string[]; recipientIds: string[]; autoDiscardDuplicates: boolean };

/** Configuração do monitoramento: filtros contra homônimos, abrangência (tribunais), quem recebe e duplicadas. */
export async function updateMonitorSettings(ctx: TenantContext, id: string, input: MonitorSettings) {
  assertCanManagePublications(ctx);
  const m = await db.djenMonitor.findFirst({ where: { id, organizationId: ctx.organizationId }, select: { id: true } });
  if (!m) throw new NotFoundError("Monitoramento não encontrado.");
  const courts = [...new Set(input.courts.map((c) => c.trim().toUpperCase()))].filter((c) => /^[A-Z0-9]{2,8}$/.test(c)).slice(0, 40);
  const wanted = [...new Set(input.recipientIds)].slice(0, 30);
  const members = wanted.length ? await db.membership.findMany({ where: { organizationId: ctx.organizationId, status: "ACTIVE", userId: { in: wanted } }, select: { userId: true } }) : [];
  if (members.length !== wanted.length) throw new ValidationError("Algum destinatário não é membro ativo do escritório.", { recipientIds: ["Destinatário inválido."] });
  const data = { requireTerms: cleanTerms(input.requireTerms), excludeTerms: cleanTerms(input.excludeTerms), courts, recipientIds: wanted, autoDiscardDuplicates: Boolean(input.autoDiscardDuplicates) };
  await db.djenMonitor.update({ where: { id }, data });
  await audit({ action: "djen.monitor_settings", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "djen_monitor", resourceId: id, metadata: { courts: courts.length, require: data.requireTerms.length, exclude: data.excludeTerms.length, recipients: wanted.length, autoDiscardDuplicates: data.autoDiscardDuplicates }, meta: ctx.meta });
}

/** Define quem recebe as publicações novas deste monitoramento: um membro, uma equipe, ou ninguém (vão para a Entrada). */
export async function setMonitorRecipients(ctx: TenantContext, id: string, input: { userId?: string | null; teamId?: string | null }) {
  assertCan(ctx, "integrations:manage");
  const userId = input.userId || null;
  const teamId = input.teamId || null;
  if (userId && teamId) throw new ValidationError("Escolha um membro OU uma equipe, não os dois.", { userId: ["Escolha um membro ou uma equipe."] });
  if (userId) {
    const ok = await db.membership.findFirst({ where: { organizationId: ctx.organizationId, userId, status: "ACTIVE", role: { permissions: { has: "inbox:read" } } }, select: { userId: true } });
    if (!ok) throw new ValidationError("Este membro não está ativo ou não tem acesso à caixa de entrada.", { userId: ["Escolha um membro com acesso à caixa de entrada."] });
  }
  if (teamId) {
    const ok = await db.workTeam.findFirst({ where: { id: teamId, organizationId: ctx.organizationId }, select: { id: true } });
    if (!ok) throw new ValidationError("Equipe inválida.", { teamId: ["Selecione uma equipe."] });
  }
  const r = await db.djenMonitor.updateMany({ where: { id, organizationId: ctx.organizationId }, data: { defaultAssigneeId: userId, defaultTeamId: teamId } });
  if (r.count !== 1) throw new NotFoundError("Monitoramento não encontrado.");
  await audit({ action: "djen.monitor_recipients", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "djen_monitor", resourceId: id, metadata: { userId, teamId }, meta: ctx.meta });
}

export async function setMonitorEnabled(ctx: TenantContext, id: string, enabled: boolean) {
  assertCanManagePublications(ctx);
  const r = await db.djenMonitor.updateMany({ where: { id, organizationId: ctx.organizationId }, data: { enabled } });
  if (r.count !== 1) throw new NotFoundError("Monitoramento não encontrado.");
  await audit({ action: enabled ? "djen.monitor_enable" : "djen.monitor_disable", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "djen_monitor", resourceId: id, meta: ctx.meta });
}

export async function deleteMonitor(ctx: TenantContext, id: string) {
  assertCanManagePublications(ctx);
  await assertMfaEnabled(ctx.userId);
  const r = await db.djenMonitor.deleteMany({ where: { id, organizationId: ctx.organizationId } });
  if (r.count !== 1) throw new NotFoundError("Monitoramento não encontrado.");
  await audit({ action: "djen.monitor_delete", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "djen_monitor", resourceId: id, meta: ctx.meta });
}

export type DjenSyncResult = {
  found: number;
  imported: number;
  alreadyKnown: number;
  cancelled: number;
  skipped: number;
  from: string;
  to: string;
  /** true = a janela inteira foi lida até o fim. false = leitura parcial (a janela NÃO avançou; a próxima execução retoma). */
  complete: boolean;
  coverage: CoverageLevel;
  runId: string;
  pages: number;
  reportedTotal: number | null;
  /** Fora da abrangência ou barradas pelo filtro de homônimos. */
  filtered: number;
};

const MAX_PAGES_PER_RUN = 40;
const CANCELLED_TAG = "cancelada no DJEN";
/** O teor é gravado junto do cabeçalho, com teto de 50.000 caracteres. */
const CONTENT_MAX = 49_000;
const cutContent = (text: string, link: string | null) =>
  text.length <= CONTENT_MAX ? text : `${text.slice(0, CONTENT_MAX)}\n\n[TEOR CORTADO: a publicação é maior do que o LegalOS guarda. Leia o texto completo no Diário${link ? `: ${link.slice(0, 500)}` : "."}]`;

/** Estado de retomada guardado no monitoramento: só vale para a MESMA janela (a paginação depende dela). */
type Checkpoint = { from: string; to: string; nextPage: number; fetched: number; created: number; known: number; cancelled: number; skipped: number; pages: number; bad?: DjenRef[]; unsaved?: DjenRef[] };
const refs = (v: unknown) => (Array.isArray(v) ? (v as DjenRef[]).slice(0, 50) : []);
const asCheckpoint = (v: unknown): Checkpoint | null => {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.floor(x) : null);
  const [fetched, created, known, cancelled, skipped, pages, nextPage] = [n(o.fetched), n(o.created), n(o.known), n(o.cancelled), n(o.skipped), n(o.pages), n(o.nextPage)];
  if (typeof o.from !== "string" || typeof o.to !== "string" || nextPage === null || nextPage < 1) return null;
  return { from: o.from, to: o.to, nextPage, fetched: fetched ?? 0, created: created ?? 0, known: known ?? 0, cancelled: cancelled ?? 0, skipped: skipped ?? 0, pages: pages ?? 0, bad: refs(o.bad), unsaved: refs(o.unsaved) };
};

export type SyncOptions = { days?: number; http?: DjenHttp; pauseMs?: number; trigger?: RunTrigger; evidenceEnvironment?: EvidenceEnvironment; now?: Date };

/**
 * Sincroniza UM monitoramento do DJEN usando o motor de execuções:
 *  - trava: só uma execução por OAB por vez (concorrência não duplica nem corrompe);
 *  - checkpoint por página: se o processo cair, a próxima execução retoma da página onde parou;
 *  - a janela só avança quando TODAS as páginas foram lidas e a contagem bate com o total informado pela fonte;
 *  - cada resultado vira evidência (inclusive falhas); respostas de transporte injetado nunca contam como prova real.
 */
export async function syncDjen(ctx: TenantContext, monitorId: string, opts: SyncOptions = {}): Promise<DjenSyncResult> {
  assertCanManagePublications(ctx);
  const m = await db.djenMonitor.findFirst({ where: { id: monitorId, organizationId: ctx.organizationId } });
  if (!m) throw new NotFoundError("Monitoramento não encontrado.");
  const now = opts.now ?? new Date();
  const today = todayYmd(ctx.timezone, now);
  const requested = opts.days && opts.days > 0 ? Math.min(opts.days, MAX_DAYS) : null;
  // ponto pendente: o que ainda não foi lido desde a última janela completa. Pedir "30 dias" nunca pula um intervalo mais antigo.
  const pending = m.lastWindowEnd ? addDays(dateToYmd(m.lastWindowEnd), -OVERLAP_DAYS) : null;
  let from = requested ? addDays(today, -requested) : pending ?? addDays(today, -FIRST_SYNC_DAYS);
  if (requested && pending && pending < from) from = pending;
  let startPage = 1;
  let acc: Omit<Checkpoint, "from" | "to" | "nextPage" | "bad" | "unsaved"> = { fetched: 0, created: 0, known: 0, cancelled: 0, skipped: 0, pages: 0 };
  const bad: DjenRef[] = []; // a fonte entregou e não dá para ler
  const unsaved: DjenRef[] = []; // lido, mas não gravado: precisa ser relido
  const cp = asCheckpoint(m.checkpoint);
  if (cp) {
    // retoma só se a janela for a mesma; senão recomeça a partir da data mais antiga ainda não concluída (idempotência cobre o reprocesso)
    if (!requested && cp.to === today) {
      from = cp.from;
      startPage = cp.nextPage;
      acc = { fetched: cp.fetched, created: cp.created, known: cp.known, cancelled: cp.cancelled, skipped: cp.skipped, pages: cp.pages };
      bad.push(...(cp.bad ?? []));
      unsaved.push(...(cp.unsaved ?? []));
    } else if (cp.from < from) {
      from = cp.from;
    }
  }
  // transporte injetado (testes) ou DJEN_API_BASE apontando para servidor local/fictício: nunca prova o DJEN real
  const environment: EvidenceEnvironment = opts.evidenceEnvironment ?? (opts.http || isLocalOrFakeUrl(djenBase()) ? "SIMULATED" : "PRODUCTION");
  const source = { kind: "DJEN" as const, id: m.id, organizationId: ctx.organizationId };

  const started = await startRun(source, opts.trigger ?? "MANUAL", { windowFrom: ymdToDate(from), windowTo: ymdToDate(today), cursor: { from, to: today, nextPage: startPage } }, now);
  if (started.locked) throw new SyncBusyError();
  const run = started.run;

  // identidade profissional: monitoramentos antigos podem não ter (a migração cobre os existentes; isto cobre qualquer exceção)
  const byText = m.kind !== "OAB";
  let professionalId = m.professionalId;
  if (!professionalId && !byText && m.oabNumber && m.oabUf) {
    professionalId = (await ensureProfessional(ctx.organizationId, { name: m.label, oabNumber: m.oabNumber, oabUf: m.oabUf }, m.createdById)).id;
    await db.djenMonitor.update({ where: { id: m.id }, data: { professionalId } });
  }

  const adapter = createDjenAdapter(opts.http ?? defaultHttp, { pauseMs: opts.pauseMs });
  const who = byText ? `${m.kind === "DOCUMENT" ? "do documento" : "do nome"} ${m.searchTerm}` : `da OAB ${m.oabUf} ${m.oabNumber}`;
  // abrangência: um tribunal só vai como filtro da própria consulta; vários são filtrados aqui (a paginação continua uma só)
  const courtSet = new Set(m.courts);
  const singleCourt = m.courts.length === 1 ? m.courts[0] : undefined;
  let filtered = 0;
  const newIds: string[] = [];
  const clientHits: string[] = [];
  let { fetched, created, known, cancelled, skipped, pages } = acc;
  let reportedTotal: number | null = null;
  let page = startPage;
  let complete = false;
  let firstPageOk = false;
  const seen = new Set<string>();
  let pause = opts.pauseMs ?? 500;

  const evidence = (operation: "checkAvailability" | "listNotices", outcome: "PASSED" | "FAILED" | "INCONCLUSIVE", reasonCode: string | null, summary: string, details: Record<string, unknown> = {}) =>
    recordEvidence({ organizationId: ctx.organizationId, source: { kind: "DJEN", id: m.id }, connectorKey: "djen", operation, accessMethod: "PUBLIC", environment, outcome, reasonCode, summary, details, runId: run.id }, now);

  // avisa o que já entrou, inclusive quando uma página seguinte falha (na próxima execução esses itens já são "conhecidos")
  const announce = async () => {
    if (clientHits.length) await flagClientNewCases(ctx, m, clientHits, run.id).catch(() => undefined);
    if (newIds.length && m.recipientIds.length) {
      const link = newIds.length === 1 ? `/escritorio/juridico/publicacoes/${newIds[0]}` : "/escritorio/juridico/publicacoes";
      await notify(m.recipientIds.map((userId) => ({ organizationId: ctx.organizationId, userId, kind: "djen.new", title: `${newIds.length} publicação(ões) nova(s) — ${m.label}`.slice(0, 200), body: "Capturadas no Diário de Justiça Eletrônico Nacional.", link, dedupeKey: `djen:${run.id}:${userId}` }))).catch(() => 0);
    }
  };

  const failRun = async (f: OperationFailure): Promise<never> => {
    const checkpoint = { from, to: today, nextPage: page, fetched, created, known, cancelled, skipped, pages, bad: bad.slice(0, 50), unsaved: unsaved.slice(0, 50) };
    await announce();
    await finishRun(run.id, "FAILED", { counters: { pages, fetched, reportedTotal, created, duplicates: known, skipped }, errorCode: f.code, errorMessage: f.message, cursor: checkpoint }, now);
    await db.djenMonitor.update({ where: { id: m.id }, data: { lastSyncAt: now, lastStatus: "ERROR", lastMessage: f.message.slice(0, 300), checkpoint: checkpoint as never } });
    if (!firstPageOk && page === startPage) await evidence("checkAvailability", "FAILED", f.code, f.message.slice(0, 200));
    await evidence("listNotices", "FAILED", f.code, f.message.slice(0, 200), { page, from, to: today });
    throw new SyncFailedError(f.message, f.code);
  };

  try {
    for (; page < startPage + MAX_PAGES_PER_RUN; page++) {
      if (page > startPage && pause) await djenSleep(pause);
      const r = await adapter.listNotices({ oabNumber: m.oabNumber ?? "", oabUf: m.oabUf ?? "", ...(byText ? { text: m.searchTerm ?? "" } : {}), ...(singleCourt ? { courtCode: singleCourt } : {}), from, to: today, page, pageSize: DJEN_PAGE_SIZE });
      if (!r.ok) return await failRun(r);
      if (!firstPageOk && page === startPage) {
        firstPageOk = true;
        await evidence("checkAvailability", "PASSED", null, "O serviço respondeu com o formato esperado.", { latencyOk: true });
      }
      if (r.throttled) pause = Math.min(8000, pause * 4);
      // página só com itens já lidos: a fonte está repetindo — não conta de novo e não fica girando
      if (r.items.length && r.items.every((c) => seen.has(c.officialId))) {
        complete = true;
        break;
      }
      for (const c of r.items) seen.add(c.officialId);
      pages++;
      fetched += r.rawCount;
      skipped += r.unparsed;
      bad.push(...r.skippedRefs);
      if (r.reportedTotal !== null) reportedTotal = r.reportedTotal;
      for (const c of r.items) {
        if (c.cancelled) {
          await markCancelled(ctx, m, c.officialId).catch(() => unsaved.push({ id: c.officialId, link: c.link }));
          cancelled++;
          continue;
        }
        if ((courtSet.size > 1 && !(c.courtCode && courtSet.has(c.courtCode.toUpperCase()))) || !passesTermFilter(c.content, m.requireTerms, m.excludeTerms)) {
          filtered++;
          continue;
        }
        let out: Awaited<ReturnType<typeof ingestCommunication>>;
        try {
          out = await ingestCommunication(ctx, { ...c, content: cutContent(c.content, c.link) }, { receivedOn: today, header: djenHeader(c, who), professionalId, syncRunId: run.id, capturedAt: now, evidence: { page, windowFrom: from, windowTo: today, monitorId: m.id, djenHash: c.officialHash ?? null, link: c.link } });
        } catch {
          // um item ruim não derruba os outros: a execução fica parcial e ele é relido
          unsaved.push({ id: c.officialId, link: c.link });
          continue;
        }
        if (out.outcome === "KNOWN") {
          known++;
          continue;
        }
        created++;
        await db.courtNotice.updateMany({ where: { id: out.noticeId, organizationId: ctx.organizationId }, data: { monitorId: m.id } });
        if (out.duplicateContent && m.autoDiscardDuplicates) {
          try {
            await closeCentralNotices(ctx, [out.noticeId], "descartar", "Publicação duplicada (descarte automático do monitoramento).");
          } catch {
            /* fica pendente para revisão */
          }
          continue;
        }
        newIds.push(out.noticeId);
        if (m.clientId && !out.duplicateContent) clientHits.push(out.noticeId);
        if (!out.duplicateContent && (m.defaultAssigneeId || m.defaultTeamId)) {
          // distribuir é conveniência: se falhar (ex.: o membro perdeu o acesso), a publicação continua na Entrada
          try {
            if (m.defaultAssigneeId) await assignNotice(ctx, out.noticeId, { userId: m.defaultAssigneeId });
            else if (m.defaultTeamId) await assignNoticeToTeam(ctx, out.noticeId, m.defaultTeamId);
          } catch {
            /* fica na Entrada */
          }
        }
      }
      // checkpoint a cada página: sinal de vida + onde retomar
      await heartbeat(run.id, { cursor: { from, to: today, nextPage: page + 1 }, counters: { pages, fetched, reportedTotal, created, duplicates: known, skipped } }, new Date());
      await db.djenMonitor.update({ where: { id: m.id }, data: { checkpoint: { from, to: today, nextPage: page + 1, fetched, created, known, cancelled, skipped, pages, bad: bad.slice(0, 50), unsaved: unsaved.slice(0, 50) } as never } });
      if (!djenHasNext({ rawCount: r.rawCount, reportedTotal }, fetched)) {
        complete = true;
        page++;
        break;
      }
    }
  } catch (e) {
    if (e instanceof ConflictError) throw e;
    // erro inesperado (banco, etc.): a execução não pode ficar "em andamento" para sempre
    await announce();
    await finishRun(run.id, "FAILED", { counters: { pages, fetched, reportedTotal, created, duplicates: known, skipped }, errorCode: "INTERNAL", errorMessage: "Falha interna ao gravar as publicações." }, now);
    await db.djenMonitor.update({ where: { id: m.id }, data: { lastSyncAt: now, lastStatus: "ERROR", lastMessage: "Falha interna ao gravar as publicações." } });
    throw e;
  }

  await announce();
  // a fonte informou um total maior do que o recebido → leitura incompleta, mesmo que as páginas tenham acabado
  const shortfall = complete && reportedTotal !== null && fetched < reportedTotal;
  const unread = [...unsaved, ...bad];
  const readAll = complete && !shortfall && !unsaved.length; // só ficaram itens que a própria fonte entrega ilegíveis
  const wholeWindow = readAll && !bad.length;
  const partial = !wholeWindow;
  const everCaptured = await db.courtNotice.count({ where: { organizationId: ctx.organizationId, originKind: "DJEN_PUBLICATION", deletedAt: null } });
  const coverage = coverageLevelOf({ reachable: true, queryCompleted: wholeWindow, partial, itemsEverCaptured: everCaptured });
  const found = fetched - skipped;
  const reasonCode = !partial ? null : !complete ? "WINDOW_TOO_LARGE" : shortfall ? "COUNT_MISMATCH" : "UNREADABLE_ITEMS";
  const listed = unread.slice(0, 3).map((b) => `id ${b.id ?? "desconhecido"}${b.link ? ` (${b.link})` : ""}`).join("; ");
  const why = !complete
    ? "A janela tem resultados demais para uma execução; a próxima continua de onde parou."
    : shortfall
      ? `O DJEN informou ${reportedTotal} publicação(ões) e entregou ${fetched}; a janela será relida.`
      : unread.length
        ? `${unread.length} publicação(ões) não puderam ser lidas; confira no Diário: ${listed}${unread.length > 3 ? "…" : ""}`
        : "";
  const message = partial ? why : `${found} publicação(ões) de ${from} a ${today}; ${created} nova(s)${filtered ? `; ${filtered} fora dos filtros` : ""}.`;
  // o que nunca fecha (total maior que o entregue, item que não grava) não pode fazer a janela crescer sem limite: passados 30 dias ela anda
  const slideTo = addDays(today, -(MAX_DAYS - OVERLAP_DAYS));
  const slide = !readAll && complete && diffDays(today, from) > MAX_DAYS && (!m.lastWindowEnd || dateToYmd(m.lastWindowEnd) < slideTo);
  const checkpoint = !readAll && !slide ? { from, to: today, nextPage: complete ? 1 : page, fetched: complete ? 0 : fetched, created: complete ? 0 : created, known: complete ? 0 : known, cancelled: complete ? 0 : cancelled, skipped: complete ? 0 : skipped, pages: complete ? 0 : pages, bad: complete ? [] : bad.slice(0, 50), unsaved: complete ? [] : unsaved.slice(0, 50) } : null;
  // um aviso por item ilegível (a chave impede repetir a cada releitura)
  if (bad.length && m.recipientIds.length) {
    await notify(bad.slice(0, 50).flatMap((b) => m.recipientIds.map((userId) => ({ organizationId: ctx.organizationId, userId, kind: "djen.unreadable", title: `Publicação que o LegalOS não conseguiu ler — ${m.label}`.slice(0, 200), body: `Confira no Diário: id ${b.id ?? "desconhecido"}${b.link ? ` — ${b.link}` : ""}`, link: "/escritorio/juridico/publicacoes", dedupeKey: `djen-unread:${m.id}:${b.id ?? b.link ?? today}:${userId}` })))).catch(() => 0);
  }

  await finishRun(run.id, partial ? "PARTIAL" : "SUCCEEDED", { counters: { pages, fetched, reportedTotal, created, duplicates: known, skipped }, coverage, errorCode: reasonCode, errorMessage: partial ? why : null, cursor: (checkpoint ?? null) as never }, now);
  await evidence("listNotices", partial ? "INCONCLUSIVE" : "PASSED", reasonCode, message.slice(0, 200), { pages, fetched, reportedTotal, created, known, skipped, cancelled, from, to: today, ...(unread.length ? { unread: unread.slice(0, 50) } : {}) });

  const verified = !partial && environment === "PRODUCTION";
  await db.djenMonitor.update({
    where: { id: m.id },
    data: {
      lastSyncAt: now,
      lastStatus: partial ? "PARTIAL" : "OK",
      lastMessage: message.slice(0, 300),
      checkpoint: (checkpoint ?? null) as never,
      ...(readAll ? { lastWindowEnd: ymdToDate(today), lastSuccessAt: now } : {}),
      ...(slide ? { lastWindowEnd: ymdToDate(slideTo) } : {}),
      ...(created > 0 ? { lastCaptureAt: now } : {}),
      ...(verified && !m.firstVerifiedAt ? { firstVerifiedAt: now } : {}),
    },
  });
  await audit({ action: "djen.sync", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "djen_monitor", resourceId: m.id, metadata: { found, imported: created, from, to: today, complete: wholeWindow, runId: run.id }, meta: ctx.meta });
  return { found, imported: created, alreadyKnown: known, cancelled, skipped, from, to: today, complete: wholeWindow, coverage, runId: run.id, pages, reportedTotal, filtered };
}

/** A fonte cancelou depois da captura: a publicação que já está no escritório é marcada (o status não muda sozinho). */
async function markCancelled(ctx: TenantContext, m: { label: string; recipientIds: string[] }, officialId: string) {
  const n = await db.courtNotice.findFirst({ where: { organizationId: ctx.organizationId, externalKey: sourceKeyOf("djen", officialId) }, select: { id: true, title: true, tags: true } });
  if (!n || n.tags.includes(CANCELLED_TAG)) return;
  await db.courtNotice.update({ where: { id: n.id }, data: { tags: [...n.tags, CANCELLED_TAG], title: `[CANCELADA NO DJEN] ${n.title}`.slice(0, 200) } });
  await notify(m.recipientIds.map((userId) => ({ organizationId: ctx.organizationId, userId, kind: "djen.cancelled", title: `Publicação cancelada no Diário — ${m.label}`.slice(0, 200), body: "Confira os prazos e tarefas criados a partir dela.", link: `/escritorio/juridico/publicacoes/${n.id}`, dedupeKey: `djen-cancel:${n.id}:${userId}` }))).catch(() => 0);
}

/**
 * Mesma consulta, uma vez só: escritórios diferentes que monitoram a MESMA OAB pedem as mesmas páginas na mesma janela.
 * O cache vive só durante um grupo (uma OAB), então a memória fica limitada; respostas que não são 200 não ficam.
 */
export function sharedDjenHttp(http: DjenHttp): DjenHttp {
  const cache = new Map<string, ReturnType<DjenHttp>>();
  return (url) => {
    let p = cache.get(url);
    if (!p) {
      p = http(url).then((r) => { if (r.status !== 200) cache.delete(url); return r; }, (e) => { cache.delete(url); throw e; });
      cache.set(url, p);
    }
    return p;
  };
}

/**
 * Execução automática: sincroniza os monitoramentos ligados, cada um com o contexto de quem o criou.
 *  - agrupa por OAB: a mesma OAB em vários escritórios é consultada uma vez (cache por grupo);
 *  - `concurrency` OABs ao mesmo tempo (padrão DJEN_CONCURRENCY ou 2: o DJEN limita rajadas com 429);
 *  - `dueBefore`: só quem não foi sincronizado desde então (vários workers não repetem o trabalho; a trava por OAB do
 *    motor de execuções cobre a corrida).
 */
export async function runDjenAll(opts: { http?: DjenHttp; pauseMs?: number; concurrency?: number; dueBefore?: Date } = {}) {
  await recoverInterruptedRuns(); // execuções que pararam de dar sinal de vida não podem travar a fonte
  const monitors = await db.djenMonitor.findMany({
    where: { enabled: true, organization: { deletedAt: null, suspendedAt: null }, ...(opts.dueBefore ? { OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: opts.dueBefore } }] } : {}) },
    select: { id: true, organizationId: true, createdById: true, oabNumber: true, oabUf: true, kind: true, searchTerm: true, clientId: true, lastSyncAt: true },
    orderBy: { lastSyncAt: { sort: "asc", nulls: "first" } },
  }).then((rows) => rows.filter((r) => !r.clientId || !r.lastSyncAt || Date.now() - r.lastSyncAt.getTime() >= CLIENT_MONITOR_INTERVAL_MS));
  const out = { total: monitors.length, ok: 0, failed: 0, busy: 0, partial: 0, imported: 0, oabs: 0 };
  const groups = new Map<string, typeof monitors>();
  for (const m of monitors) {
    const k = m.kind === "OAB" ? `${m.oabUf}:${m.oabNumber}` : `${m.kind}:${(m.searchTerm ?? "").toUpperCase()}`;
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  out.oabs = groups.size;
  // transporte real embrulhado no cache continua sendo prova real; transporte injetado (testes) continua simulado
  const environment: EvidenceEnvironment | undefined = opts.http ? undefined : isLocalOrFakeUrl(djenBase()) ? "SIMULATED" : "PRODUCTION";
  const runOne = async (mon: (typeof monitors)[number], http: DjenHttp) => {
    try {
      const ctx = await resolveTenantContext(mon.createdById, mon.organizationId, {});
      if (!ctx || (!ctx.permissions.has("cases:write") && !ctx.permissions.has("integrations:manage"))) {
        await db.djenMonitor.update({ where: { id: mon.id }, data: { lastSyncAt: new Date(), lastStatus: "ERROR", lastMessage: "Quem criou este monitoramento não tem mais permissão para consultar publicações." } });
        out.failed++;
        return;
      }
      const r = await syncDjen(ctx, mon.id, { pauseMs: opts.pauseMs, http, trigger: "CRON", ...(environment ? { evidenceEnvironment: environment } : {}) });
      if (r.complete) out.ok++;
      else out.partial++;
      out.imported += r.imported;
    } catch (e) {
      if (e instanceof SyncBusyError) out.busy++;
      else out.failed++; // o motivo já ficou gravado no monitoramento
    }
  };
  const queue = [...groups.values()];
  const lanes = Math.max(1, Math.min(8, opts.concurrency ?? (Number(process.env.DJEN_CONCURRENCY ?? 2) || 2)));
  await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, async () => {
    for (let g = queue.shift(); g; g = queue.shift()) {
      const http = sharedDjenHttp(opts.http ?? defaultHttp);
      for (const mon of g) await runOne(mon, http);
    }
  }));
  return out;
}


/* ───────────── "Seu cliente foi processado" ───────────── */

export { CLIENT_MONITOR_INTERVAL_MS };
const CLIENT_MONITOR_MAX = Math.max(1, Number(process.env.DJEN_CLIENT_MONITOR_MAX ?? 300) || 300);
const CLIENT_NEW_CASE_TAG = "cliente: processo novo";

/** Cria (uma vez) o monitoramento por nome de cada cliente ativo. Nomes curtos demais ficam de fora para evitar homônimos. */
export async function monitorAllClients(ctx: TenantContext): Promise<{ created: number; already: number; skipped: { name: string; reason: string }[] }> {
  assertCanManagePublications(ctx);
  const [clients, existing] = await Promise.all([
    db.client.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, status: "ACTIVE" }, select: { id: true, name: true, type: true }, orderBy: { createdAt: "asc" }, take: 2000 }),
    db.djenMonitor.findMany({ where: { organizationId: ctx.organizationId, kind: "NAME" }, select: { searchTerm: true, clientId: true } }),
  ]);
  const terms = new Set(existing.map((e) => (e.searchTerm ?? "").toUpperCase()));
  const byClient = new Set(existing.map((e) => e.clientId).filter(Boolean));
  let created = 0;
  let already = 0;
  const skipped: { name: string; reason: string }[] = [];
  const current = await db.djenMonitor.count({ where: { organizationId: ctx.organizationId, clientId: { not: null } } });
  for (const c of clients) {
    if (byClient.has(c.id)) { already++; continue; }
    let term: string;
    try { term = normalizeSearchTerm("NAME", c.name); } catch { skipped.push({ name: c.name, reason: "nome incompleto (precisa de nome e sobrenome)" }); continue; }
    if (term.replace(/\s/g, "").length < 8) { skipped.push({ name: c.name, reason: "nome curto demais (muitos homônimos)" }); continue; }
    if (terms.has(term)) { already++; continue; }
    if (current + created >= CLIENT_MONITOR_MAX) { skipped.push({ name: c.name, reason: `limite de ${CLIENT_MONITOR_MAX} clientes monitorados` }); continue; }
    await db.djenMonitor.create({ data: { organizationId: ctx.organizationId, label: `Cliente: ${c.name}`.slice(0, 80), kind: "NAME", searchTerm: term, personType: c.type === "COMPANY" ? "PJ" : "PF", clientId: c.id, recipientIds: [ctx.userId], createdById: ctx.userId } });
    terms.add(term);
    created++;
  }
  await audit({ action: "djen.monitor_clients", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "djen_monitor", metadata: { created, already, skipped: skipped.length }, meta: ctx.meta });
  return { created, already, skipped: skipped.slice(0, 50) };
}

/**
 * Publicação achada pelo nome de um cliente num processo que o escritório não acompanha: provável processo novo
 * envolvendo o cliente. Marca a publicação e avisa quem recebe os avisos do monitoramento (ou quem administra).
 */
async function flagClientNewCases(ctx: TenantContext, m: { id: string; label: string; clientId: string | null; recipientIds: string[] }, noticeIds: string[], runId: string) {
  const notices = await db.courtNotice.findMany({ where: { id: { in: noticeIds }, organizationId: ctx.organizationId }, select: { id: true, caseId: true, caseNumber: true, courtCode: true, tags: true } });
  const known = new Set((await db.case.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, number: { in: notices.map((n) => n.caseNumber).filter((x): x is string => Boolean(x)) } }, select: { number: true } })).map((c) => c.number));
  const fresh = notices.filter((n) => !n.caseId && !(n.caseNumber && known.has(n.caseNumber)));
  if (!fresh.length) return;
  for (const n of fresh) await db.courtNotice.update({ where: { id: n.id }, data: { tags: [...new Set([...n.tags, CLIENT_NEW_CASE_TAG])] } });
  const client = m.clientId ? await db.client.findFirst({ where: { id: m.clientId, organizationId: ctx.organizationId }, select: { name: true } }) : null;
  let to = m.recipientIds;
  if (!to.length) to = (await db.membership.findMany({ where: { organizationId: ctx.organizationId, status: "ACTIVE", OR: [{ role: { permissions: { has: "integrations:manage" } } }, { role: { key: "OWNER" } }] }, select: { userId: true } })).map((x) => x.userId);
  const numbers = [...new Set(fresh.map((n) => n.caseNumber ?? "sem número"))];
  await notify(to.map((userId) => ({
    organizationId: ctx.organizationId, userId, kind: "djen.client_new_case",
    title: `Possível processo novo envolvendo ${client?.name ?? m.label.replace(/^Cliente: /, "")}`.slice(0, 200),
    body: `${numbers.slice(0, 3).join(", ")}${numbers.length > 3 ? ` e mais ${numbers.length - 3}` : ""} — o escritório ainda não acompanha. Confira se é o seu cliente (pode ser homônimo).`,
    link: fresh.length === 1 ? `/escritorio/juridico/publicacoes/${fresh[0]!.id}` : "/escritorio/juridico/publicacoes",
    dedupeKey: `djen-client-new:${runId}:${userId}`,
  }))).catch(() => 0);
}
