/**
 * Atualização automática dos processos do TJSP pela consulta pública do e-SAJ (1º grau).
 *
 * - Sem login e sem cofre: só lê o que o site mostra para qualquer pessoa.
 * - Mesmo processo em vários escritórios: o tribunal é consultado uma vez e cada escritório recebe.
 * - Leitura incremental: para na primeira movimentação já guardada.
 * - Um processo por vez, com pausa entre as páginas, e para tudo se o e-SAJ recusar o acesso.
 * - Nunca abre documento nem intimação (ver src/lib/robots/esaj/consulta.ts).
 */
import { db } from "@/lib/db/client";
import { OWNER_ROLE_KEY } from "@/lib/permissions/roles";
import { esajFetchHttp, esajReadProcess, EsajError, type EsajHttp, type EsajReadResult } from "@/lib/robots/esaj/consulta";
import type { TenantContext } from "@/server/context";
import { ingestCourtSync, type CourtSyncContract } from "@/server/services/court-sync-ingest.service";
import { resolveTenantContext } from "@/server/services/tenant.service";

export const ESAJ_TARGET = "esaj-tjsp-1g";
const KNOWN_KEEP = 40;
const CLAIM_TTL_MIN = 20;
/** Espera crescente entre tentativas que falharam (minutos). */
const BACKOFF_MIN = [2, 4, 30, 120, 360];

type EsajState = {
  lastSyncAt?: string;
  claimedAt?: string | null;
  known?: string[];
  codigo?: string;
  /** última tentativa que não deu certo (lastSyncAt só avança no sucesso) */
  attemptAt?: string;
  /** falhas seguidas; define a espera até a próxima tentativa */
  failureCount?: number;
  lastStatus?: "OK" | "SECRET" | "NOT_FOUND" | "ERROR";
  lastMessage?: string;
  /** segredo, não encontrado ou falha: tenta de novo só depois desta data */
  skipUntil?: string;
};

type DueCase = { id: string; organization_id: string; number: string; created_by_id: string | null; court: string | null; court_system: string | null; court_unit: string | null; state: EsajState | null };

const digits = (v: string) => v.replace(/\D/g, "");

/** Processos ativos do TJSP (8.26) que não são acompanhados por outro robô e venceram o intervalo. */
async function listDueCases(dueBefore: Date, limit: number): Promise<DueCase[]> {
  return db.$queryRaw<DueCase[]>`
    SELECT c.id, c.organization_id, c.number, c.created_by_id, c.court, c.court_system, c.court_unit, s.state
    FROM cases c
    LEFT JOIN eproc_case_sync_states s ON s.organization_id = c.organization_id AND s.case_id = c.id AND s.target = ${ESAJ_TARGET}
    JOIN organizations o ON o.id = c.organization_id AND o.deleted_at IS NULL AND o.suspended_at IS NULL
    WHERE c.deleted_at IS NULL AND c.status = 'ACTIVE' AND c.number IS NOT NULL AND c.court_monitoring
      AND regexp_replace(c.number, '\\D', '', 'g') ~ '^[0-9]{13}826[0-9]{4}$'
      AND coalesce(lower(c.court_system), '') NOT IN ('pje', 'pje-mni', 'eproc')
      AND (s.state->>'lastSyncAt' IS NULL OR (s.state->>'lastSyncAt')::timestamptz < ${dueBefore})
      AND (s.state->>'skipUntil' IS NULL OR (s.state->>'skipUntil')::timestamptz < now())
      AND (s.state->>'claimedAt' IS NULL OR (s.state->>'claimedAt')::timestamptz < now() - make_interval(mins => ${CLAIM_TTL_MIN}::int))
    ORDER BY coalesce(s.state->>'attemptAt', s.state->>'lastSyncAt') NULLS FIRST, c.created_at
    LIMIT ${limit}::int`;
}

/** Marca o processo como "em leitura" só se ninguém pegou antes (vários workers não repetem). */
async function claim(c: DueCase): Promise<boolean> {
  const rows = await db.$queryRaw<{ case_id: string }[]>`
    INSERT INTO eproc_case_sync_states (organization_id, case_id, target, state, updated_at)
    VALUES (${c.organization_id}::uuid, ${c.id}::uuid, ${ESAJ_TARGET}, jsonb_build_object('claimedAt', now()), now())
    ON CONFLICT (organization_id, case_id, target) DO UPDATE
      SET state = eproc_case_sync_states.state || jsonb_build_object('claimedAt', now()), updated_at = now()
      WHERE eproc_case_sync_states.state->>'claimedAt' IS NULL
         OR (eproc_case_sync_states.state->>'claimedAt')::timestamptz < now() - make_interval(mins => ${CLAIM_TTL_MIN}::int)
    RETURNING case_id`;
  return rows.length > 0;
}

async function saveState(c: DueCase, state: EsajState) {
  const json = JSON.stringify({ ...state, claimedAt: null });
  await db.$executeRaw`
    INSERT INTO eproc_case_sync_states (organization_id, case_id, target, state, updated_at)
    VALUES (${c.organization_id}::uuid, ${c.id}::uuid, ${ESAJ_TARGET}, ${json}::jsonb, now())
    ON CONFLICT (organization_id, case_id, target) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`;
}

function failed(state: EsajState, now: Date): EsajState {
  const failureCount = (state.failureCount ?? 0) + 1;
  const wait = BACKOFF_MIN[Math.min(failureCount, BACKOFF_MIN.length) - 1]!;
  return { ...state, failureCount, lastStatus: "ERROR", skipUntil: new Date(now.getTime() + wait * 60_000).toISOString() };
}

/** Quem "assina" a gravação: quem cadastrou o processo; se não houver mais, um sócio do escritório. */
async function caseContext(c: DueCase): Promise<TenantContext | null> {
  if (c.created_by_id) {
    const ctx = await resolveTenantContext(c.created_by_id, c.organization_id, {});
    if (ctx?.permissions.has("cases:write")) return ctx;
  }
  const owner = await db.membership.findFirst({
    where: { organizationId: c.organization_id, status: "ACTIVE", role: { key: OWNER_ROLE_KEY }, user: { disabledAt: null } },
    select: { userId: true },
    orderBy: { createdAt: "asc" },
  });
  return owner ? resolveTenantContext(owner.userId, c.organization_id, {}) : null;
}

export function buildEsajContract(read: EsajReadResult, startedAt: Date, completedAt: Date): CourtSyncContract {
  const h = read.header;
  const events = read.movements.map((m) => ({
    externalId: m.externalId,
    occurredAt: m.date ? m.date.toISOString() : null,
    title: m.title,
    description: m.complement,
    documentIds: [],
  }));
  const unit = [h.courtUnit, h.forum].filter(Boolean).join(" · ").slice(0, 500) || null;
  return {
    contractVersion: "1.0",
    sync: {
      syncId: `esaj:${startedAt.getTime()}`,
      status: "complete",
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      cursor: null,
      coverage: { events: read.reachedEnd ? "complete" : "partial", documents: "unknown" },
      counts: { events: events.length, documents: 0, downloaded: 0, pending: 0, failed: 0 },
    },
    process: {
      processNumber: h.number,
      court: { tribunal: "TJSP", system: "ESAJ", degree: "1º grau" },
      class: h.className,
      competence: h.subject,
      status: h.status?.slice(0, 120) ?? null,
      courtUnit: unit,
      filedAt: h.distributedAt ? h.distributedAt.toISOString() : null,
      retrievedAt: completedAt.toISOString(),
    },
    events,
    documents: [],
  };
}

export type EsajRunResult = { processes: number; cases: number; ok: number; secret: number; notFound: number; failed: number; newEvents: number; blocked: boolean };

/**
 * Uma rodada: pega os processos vencidos, lê cada número uma vez e grava em todos os escritórios que o têm.
 * `http` é trocável nos testes; `pauseMs` espaça as páginas e os processos.
 */
export async function runEsajAll(opts: {
  http?: EsajHttp;
  dueBefore?: Date;
  limit?: number;
  pauseMs?: number;
  maxPages?: number;
  deadline?: number;
} = {}): Promise<EsajRunResult> {
  const out: EsajRunResult = { processes: 0, cases: 0, ok: 0, secret: 0, notFound: 0, failed: 0, newEvents: 0, blocked: false };
  const due = await listDueCases(opts.dueBefore ?? new Date(), opts.limit ?? 200);
  const groups = new Map<string, DueCase[]>();
  for (const c of due) groups.set(digits(c.number), [...(groups.get(digits(c.number)) ?? []), c]);
  const http = opts.http ?? esajFetchHttp();
  const pauseMs = opts.pauseMs ?? 1500;
  const pause = () => (pauseMs ? new Promise((r) => setTimeout(r, pauseMs)) : Promise.resolve());

  for (const [cnj, all] of groups) {
    if (opts.deadline && Date.now() > opts.deadline) break;
    const cases: DueCase[] = [];
    for (const c of all) if (await claim(c)) cases.push(c);
    if (!cases.length) continue;
    out.processes++;
    out.cases += cases.length;

    // para onde todos já estão em dia: só o que todos conhecem encerra a leitura
    const sets = cases.map((c) => new Set(c.state?.known ?? []));
    const known = new Set([...sets[0]!].filter((id) => sets.every((s) => s.has(id))));
    const startedAt = new Date();
    let read: EsajReadResult;
    try {
      read = await esajReadProcess(cnj, { http, known, pauseMs, maxPages: opts.maxPages });
    } catch (e) {
      const err = e instanceof EsajError ? e : null;
      const now = new Date();
      for (const c of cases) {
        const prev = c.state ?? {};
        const base: EsajState = { ...prev, attemptAt: now.toISOString(), lastMessage: (e instanceof Error ? e.message : "Erro na consulta").slice(0, 300) };
        if (err?.code === "SECRET") await saveState(c, { ...base, failureCount: 0, lastStatus: "SECRET", skipUntil: new Date(now.getTime() + 7 * 86_400_000).toISOString() });
        else if (err?.code === "NOT_FOUND") await saveState(c, { ...base, failureCount: 0, lastStatus: "NOT_FOUND", skipUntil: new Date(now.getTime() + 3 * 86_400_000).toISOString() });
        // também no bloqueio: sem a espera, o mesmo processo ficaria sempre em primeiro e travaria a fila
        else await saveState(c, failed(base, now));
      }
      if (err?.code === "SECRET") out.secret++;
      else if (err?.code === "NOT_FOUND") out.notFound++;
      else out.failed++;
      if (err?.code === "BLOCKED") { out.blocked = true; break; }
      await pause();
      continue;
    }
    const completedAt = new Date();
    const contract = buildEsajContract(read, startedAt, completedAt);
    const newestIds = read.movements.map((m) => m.externalId);
    let anyOk = false;
    for (const c of cases) {
      try {
        const ctx = await caseContext(c);
        if (!ctx) throw new Error("Ninguém com permissão para gravar neste escritório.");
        if (contract.events.length) {
          const r = await ingestCourtSync(ctx, c.id, contract);
          out.newEvents += r.insertedEvents;
        }
        // Não grava o sistema: a consulta pública não prova que o processo tramita no e-SAJ, e a marca o tirava do eproc.
        if (!c.court || !c.court_unit) {
          await db.case.update({
            where: { id: c.id },
            data: {
              ...(c.court ? {} : { court: "TJSP" }),
              ...(c.court_unit || !contract.process.courtUnit ? {} : { courtUnit: contract.process.courtUnit.slice(0, 300) }),
            },
          });
        }
        const knownNext = [...new Set([...newestIds, ...(c.state?.known ?? [])])].slice(0, KNOWN_KEEP);
        await saveState(c, { lastSyncAt: completedAt.toISOString(), known: knownNext, codigo: read.header.codigo, lastStatus: "OK", lastMessage: `${read.movements.length} movimentação(ões) nova(s) lida(s)` });
        anyOk = true;
      } catch (e) {
        await saveState(c, failed({ ...(c.state ?? {}), attemptAt: completedAt.toISOString(), lastMessage: (e instanceof Error ? e.message : "Erro ao gravar").slice(0, 300) }, completedAt));
      }
    }
    if (anyOk) out.ok++;
    else out.failed++;
    await pause();
  }
  return out;
}
