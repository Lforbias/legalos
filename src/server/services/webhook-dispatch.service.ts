import { randomUUID } from "node:crypto";
import { BOX_AVAILABLE, isBoxEvent } from "@/lib/box-retirement";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { endpointWants, eventsForAudit, safeMetadata, WEBHOOK_EVENT_DEFS, type WebhookEnvelope, type WebhookEvent } from "@/lib/webhooks/events";

/**
 * Enfileiramento de eventos de webhook. Separado de webhook.service para que a auditoria possa publicar eventos
 * sem ciclo de importação (webhook.service também audita).
 */

// --- Cache de assinaturas por escritório -------------------------------------------------------------------------
// Evita uma consulta por ação auditada: a maioria dos escritórios não tem webhook, e a resposta "ninguém assina"
// fica guardada por alguns segundos. Alterações feitas nesta instância limpam o cache na hora.
const CACHE_TTL_MS = 15_000;
const subsCache = new Map<string, { events: string[][]; at: number }>();

export function invalidateWebhookSubscriptions(organizationId?: string) {
  if (organizationId) subsCache.delete(organizationId);
  else subsCache.clear();
}

async function subscriptions(organizationId: string): Promise<string[][]> {
  const hit = subsCache.get(organizationId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.events;
  const rows = await db.webhookEndpoint.findMany({ where: { organizationId, deletedAt: null, enabled: true }, select: { events: true } });
  const events = rows.map((r) => r.events);
  subsCache.set(organizationId, { events, at: Date.now() });
  return events;
}

// --- Disparos em segundo plano ------------------------------------------------------------------------------------
const pending = new Set<Promise<unknown>>();
function background(p: Promise<unknown>) {
  const tracked = p.catch((err) => logger.error("webhook.background_failed", { error: err instanceof Error ? err.message : String(err) })).finally(() => pending.delete(tracked));
  pending.add(tracked);
}

/** Aguarda os disparos em segundo plano (usado em testes e em desligamento gracioso). */
export async function flushWebhookEmits(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.());
let COMMIT_WAITS_MS = [50, 200, 750, 2_000, 5_000, 15_000, 30_000];
/** Só para testes: encurta a espera pela confirmação da transação. */
export function setCommitWaitsForTests(ms: number[]) {
  COMMIT_WAITS_MS = ms;
}

/** Espera a transação que gravou a auditoria terminar. Se ela foi desfeita, o registro nunca aparece e nada é enviado. */
async function waitCommitted(auditId: string): Promise<boolean> {
  for (const ms of COMMIT_WAITS_MS) {
    await sleep(ms);
    if (await db.auditLog.findUnique({ where: { id: auditId }, select: { id: true } })) return true;
  }
  return false;
}

/** Cria as entregas para os webhooks ativos que assinaram o evento (nome exato, `grupo.*` ou `*`). */
async function enqueue(organizationId: string, type: string, eventId: string, payload: object): Promise<number> {
  const endpoints = await db.webhookEndpoint.findMany({ where: { organizationId, deletedAt: null, enabled: true }, select: { id: true, events: true } });
  const targets = endpoints.filter((e) => endpointWants(e.events, type));
  if (!targets.length) return 0;
  const r = await db.webhookDelivery.createMany({
    data: targets.map((e) => ({ organizationId, endpointId: e.id, eventId, eventType: type, payload })),
    skipDuplicates: true,
  });
  return r.count;
}

type LegacyEnvelope = { id: string; type: string; createdAt: string; data: Record<string, unknown> };

/** Enfileira o evento para cada webhook ativo que o assinou. Nunca derruba a operação de origem. Carga mínima: só identificadores. */
export async function emitWebhookEvent(organizationId: string, type: WebhookEvent, data: Record<string, unknown>): Promise<number> {
  if (!BOX_AVAILABLE && isBoxEvent(type)) return 0;
  try {
    const eventId = randomUUID();
    const payload: LegacyEnvelope = { id: eventId, type, createdAt: new Date().toISOString(), data };
    return await enqueue(organizationId, type, eventId, payload);
  } catch (err) {
    logger.error("webhook.emit_failed", { type, error: err instanceof Error ? err.message : String(err) });
    return 0;
  }
}

export type DomainEvent = {
  organizationId: string;
  type: WebhookEvent;
  actorUserId?: string | null;
  resource?: { type?: string; id?: string | null };
  data?: Record<string, unknown>;
  occurredAt?: Date;
};

function envelope(e: DomainEvent): WebhookEnvelope {
  const at = (e.occurredAt ?? new Date()).toISOString();
  return {
    id: randomUUID(),
    type: e.type,
    createdAt: at,
    occurredAt: at,
    organizationId: e.organizationId,
    actor: { userId: e.actorUserId ?? null },
    resource: { type: e.resource?.type ?? WEBHOOK_EVENT_DEFS[e.type].resource, id: e.resource?.id ?? null },
    data: safeMetadata(e.data),
  };
}

async function publish(events: DomainEvent[], auditId?: string) {
  const org = events[0]!.organizationId;
  const subs = await subscriptions(org);
  const wanted = events.filter((e) => subs.some((s) => endpointWants(s, e.type)));
  if (!wanted.length) return;
  if (auditId && !(await waitCommitted(auditId))) return;
  for (const e of wanted) {
    const env = envelope(e);
    await enqueue(org, e.type, env.id, env);
  }
}

/** Publica um evento de domínio em segundo plano (sem esperar rede nem banco). Nunca lança. */
export function emitDomainEvent(e: DomainEvent): void {
  try {
    if (!BOX_AVAILABLE && isBoxEvent(e.type)) return;
    background(publish([e]));
  } catch (err) {
    logger.error("webhook.emit_failed", { type: e.type, error: err instanceof Error ? err.message : String(err) });
  }
}

export type AuditedAction = {
  id: string;
  action: string;
  organizationId?: string | null;
  userId?: string | null;
  resourceType?: string;
  resourceId?: string;
  result?: string;
  metadata?: Record<string, unknown>;
};

/**
 * Chamado pela auditoria logo depois de gravar a trilha. Não espera nada: o trabalho roda em segundo plano.
 * Se a auditoria foi gravada dentro de uma transação, só publica depois que ela for confirmada.
 */
export function emitFromAudit(a: AuditedAction, inTransaction: boolean): void {
  if (!a.organizationId || (a.result && a.result !== "SUCCESS")) return;
  const types = eventsForAudit(a.action, a.metadata).filter((t) => BOX_AVAILABLE || !isBoxEvent(t));
  if (!types.length) return;
  const occurredAt = new Date();
  const events = types.map((type) => ({
    organizationId: a.organizationId!,
    type,
    actorUserId: a.userId ?? null,
    resource: { type: a.resourceType, id: a.resourceId ?? null },
    data: a.metadata,
    occurredAt,
  }));
  background(publish(events, inTransaction ? a.id : undefined));
}
