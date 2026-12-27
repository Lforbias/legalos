/**
 * Dossiês em lotes, pela rotina do Drive: a carga de quem já era cliente (só quando o dono manda) e a atualização de
 * quem já tem dossiê (com o Drive ligado, mesmo com a carga parada: é o que tira do Drive o que virou sigiloso).
 * Um cliente por vez, com poucos por rodada; se o Google pedir para diminuir o ritmo, a rodada para ali.
 */
import { db } from "@/lib/db/client";
import { OWNER_ROLE_KEY } from "@/lib/permissions/roles";
import { logger } from "@/lib/logging/logger";
import { ConflictError } from "@/lib/permissions/check";
import type { FetchFn } from "@/lib/google/drive";
import type { TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertDossierAccess } from "./dossier.service";
import { DriveBusyError, removeDossier, sendDossierToDrive } from "./dossier-drive.service";
import { assertMfaEnabled } from "./mfa.service";
import { resolveTenantContext } from "./tenant.service";

const PER_ROUND = 10;
const ROUND_MS = 45_000;
const MAX_ATTEMPTS = 5;
const RETRY_MIN = [5, 30, 180, 720];
/** Intervalo mínimo entre duas conferências do mesmo cliente sem processo alterado. */
const REFRESH_MIN = 30;

export async function setDossierLoad(ctx: TenantContext, on: boolean): Promise<void> {
  assertDossierAccess(ctx);
  const org = ctx.organizationId;
  if (on) {
    await assertMfaEnabled(ctx.userId);
    const g = await db.googleIntegration.findUnique({ where: { organizationId: org } });
    if (!g?.enabled || !g.refreshTokenEnc) throw new ConflictError("Ligue o Google Drive antes de começar a carga.");
    // começar de novo dá outra chance a quem tinha falhado
    await db.dossierFailure.deleteMany({ where: { organizationId: org } });
  }
  await db.googleIntegration.updateMany({ where: { organizationId: org }, data: { dossierLoadById: on ? ctx.userId : null } });
  await audit({ action: on ? "dossier.load_start" : "dossier.load_pause", organizationId: org, userId: ctx.userId, resourceType: "google_integration", resourceId: org, meta: ctx.meta });
}

export async function getDossierLoadStatus(ctx: TenantContext) {
  assertDossierAccess(ctx);
  const org = ctx.organizationId;
  const [g, total, homes, failed, last] = await Promise.all([
    db.googleIntegration.findUnique({ where: { organizationId: org }, select: { dossierLoadById: true } }),
    db.client.count({ where: { organizationId: org, deletedAt: null } }),
    db.dossierFile.findMany({ where: { organizationId: org, path: "." }, select: { clientId: true } }),
    db.dossierFailure.count({ where: { organizationId: org, attempts: { gte: MAX_ATTEMPTS } } }),
    db.dossierFailure.findFirst({ where: { organizationId: org }, orderBy: { nextAt: "desc" }, select: { lastError: true } }),
  ]);
  const done = await db.client.count({ where: { organizationId: org, deletedAt: null, id: { in: homes.map((h) => h.clientId) } } });
  return { on: !!g?.dossierLoadById, total, done, failed, lastError: last?.lastError ?? null };
}

/** Atualiza quem já tem dossiê: primeiro quem teve processo alterado, depois o mais antigo. */
export async function runDossierRefresh(opts: { limit?: number; budgetMs?: number } = {}, f: FetchFn = fetch) {
  const out = { dossiersUpdated: 0, dossierRefreshFailures: 0 };
  const stopAt = Date.now() + (opts.budgetMs ?? ROUND_MS);
  const due = await db.$queryRaw<{ organizationId: string; clientId: string; deleted: boolean; attempts: number | null }[]>`
    SELECT d.organization_id AS "organizationId", d.client_id AS "clientId", (c.id IS NULL OR c.deleted_at IS NOT NULL) AS deleted, x.attempts
    FROM dossier_files d
    JOIN google_integrations g ON g.organization_id = d.organization_id AND g.enabled AND g.refresh_token_enc IS NOT NULL
    LEFT JOIN clients c ON c.id = d.client_id AND c.organization_id = d.organization_id
    LEFT JOIN dossier_failures x ON x.organization_id = d.organization_id AND x.client_id = d.client_id
    CROSS JOIN LATERAL (
      SELECT EXISTS (SELECT 1 FROM case_parties p JOIN cases k ON k.id = p.case_id WHERE p.client_id = d.client_id AND p.organization_id = d.organization_id AND k.updated_at > d.updated_at) AS changed
    ) s
    WHERE d.path = '.' AND (x.client_id IS NULL OR x.next_at <= now())
      AND (s.changed OR c.id IS NULL OR c.deleted_at IS NOT NULL OR d.updated_at < now() - make_interval(mins => ${REFRESH_MIN}))
    ORDER BY (c.id IS NULL OR c.deleted_at IS NOT NULL) DESC, s.changed DESC, d.updated_at
    LIMIT ${opts.limit ?? PER_ROUND}`;

  const owners = new Map<string, TenantContext | null>();
  const busy = new Set<string>();
  for (const row of due) {
    if (Date.now() >= stopAt) break;
    const org = row.organizationId;
    if (busy.has(org)) continue;
    if (!owners.has(org)) {
      const m = await db.membership.findFirst({ where: { organizationId: org, status: "ACTIVE", role: { key: OWNER_ROLE_KEY }, user: { disabledAt: null } }, select: { userId: true }, orderBy: { createdAt: "asc" } });
      owners.set(org, m ? await resolveTenantContext(m.userId, org) : null);
    }
    const ctx = owners.get(org);
    if (!ctx) continue;
    try {
      if (row.deleted) await removeDossier(ctx, row.clientId, f);
      else await sendDossierToDrive(ctx, row.clientId, f);
      await db.dossierFailure.deleteMany({ where: { organizationId: org, clientId: row.clientId } });
      out.dossiersUpdated++;
    } catch (e) {
      if (e instanceof DriveBusyError) {
        busy.add(org);
        continue;
      }
      await recordFailure(org, row.clientId, (row.attempts ?? 0) + 1, e);
      out.dossierRefreshFailures++;
    }
  }
  return out;
}

async function recordFailure(organizationId: string, clientId: string, attempts: number, e: unknown) {
  const data = { attempts, lastError: (e instanceof Error ? e.message : String(e)).slice(0, 300), nextAt: new Date(Date.now() + (RETRY_MIN[attempts - 1] ?? 720) * 60_000) };
  await db.dossierFailure.upsert({ where: { organizationId_clientId: { organizationId, clientId } }, create: { organizationId, clientId, ...data }, update: data });
  logger.warn("dossier.send_failed", { clientId, attempts, error: data.lastError });
}

export async function runDossierLoad(opts: { limit?: number; budgetMs?: number } = {}, f: FetchFn = fetch) {
  const out = { dossiers: 0, dossierFailures: 0 };
  const limit = opts.limit ?? PER_ROUND;
  const stopAt = Date.now() + (opts.budgetMs ?? ROUND_MS);
  const loads = await db.googleIntegration.findMany({ where: { enabled: true, refreshTokenEnc: { not: null }, dossierLoadById: { not: null } }, select: { organizationId: true, dossierLoadById: true }, orderBy: { dossierLoadUntil: { sort: "asc", nulls: "first" } } });

  for (const load of loads) {
    if (out.dossiers + out.dossierFailures >= limit || Date.now() >= stopAt) break;
    const org = load.organizationId;
    // uma rodada por escritório de cada vez
    const claimed = await db.googleIntegration.updateMany({ where: { organizationId: org, OR: [{ dossierLoadUntil: null }, { dossierLoadUntil: { lt: new Date() } }] }, data: { dossierLoadUntil: new Date(Date.now() + 5 * 60_000) } });
    if (!claimed.count) continue;
    let release = new Date();
    try {
      const ctx = await resolveTenantContext(load.dossierLoadById!, org);
      // quem mandou começar deixou de ser dono: a carga para
      if (!ctx?.isOwner) {
        await db.googleIntegration.updateMany({ where: { organizationId: org }, data: { dossierLoadById: null } });
        continue;
      }
      const pending = await db.$queryRaw<{ id: string; attempts: number | null }[]>`
        SELECT c.id, x.attempts FROM clients c
        LEFT JOIN dossier_files d ON d.organization_id = c.organization_id AND d.client_id = c.id AND d.path = '.'
        LEFT JOIN dossier_failures x ON x.organization_id = c.organization_id AND x.client_id = c.id
        WHERE c.organization_id = ${org}::uuid AND c.deleted_at IS NULL AND d.client_id IS NULL
          AND (x.client_id IS NULL OR (x.attempts < ${MAX_ATTEMPTS} AND x.next_at <= now()))
        ORDER BY (c.status = 'ACTIVE') DESC, c.created_at, c.id
        LIMIT ${limit - out.dossiers - out.dossierFailures}`;
      for (const row of pending) {
        if (Date.now() >= stopAt) break;
        // pausada no meio da rodada
        if (!(await db.googleIntegration.count({ where: { organizationId: org, enabled: true, dossierLoadById: { not: null } } }))) break;
        try {
          await sendDossierToDrive(ctx, row.id, f);
          await db.dossierFailure.deleteMany({ where: { organizationId: org, clientId: row.id } });
          out.dossiers++;
        } catch (e) {
          if (e instanceof DriveBusyError) {
            release = new Date(Date.now() + 10 * 60_000);
            break;
          }
          await recordFailure(org, row.id, (row.attempts ?? 0) + 1, e);
          out.dossierFailures++;
        }
      }
    } catch (e) {
      logger.warn("dossier.load_round_failed", { organizationId: org, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
    } finally {
      await db.googleIntegration.updateMany({ where: { organizationId: org }, data: { dossierLoadUntil: release } });
    }
  }
  return out;
}
