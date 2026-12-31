/** API v1: repetição segura (Idempotency-Key) e limite por escritório definido no admin. */
import { createHash } from "node:crypto";
import { db } from "@/lib/db/client";
import { RateLimiter } from "@/lib/security/rate-limit";

const DAY = 86_400_000;
const limiters = new Map<number, RateLimiter>();

export async function officeLimitAllows(organizationId: string): Promise<boolean> {
  const l = await db.apiLimit.findUnique({ where: { organizationId }, select: { perMinute: true } });
  if (!l) return true;
  let limiter = limiters.get(l.perMinute);
  if (!limiter) limiters.set(l.perMinute, (limiter = new RateLimiter(l.perMinute, 60_000)));
  return limiter.check(organizationId);
}

type Reservation = { kind: "new" } | { kind: "replay"; status: number; body: string } | { kind: "error"; status: number; code: string; message: string };

export async function replayOrReserve(apiKeyId: string, idemKey: string, request: string): Promise<Reservation> {
  if (!/^[\x21-\x7e]{1,100}$/.test(idemKey)) return { kind: "error", status: 422, code: "validation_error", message: "Idempotency-Key deve ter de 1 a 100 caracteres sem espaços." };
  const requestHash = createHash("sha256").update(request).digest("hex");
  await db.apiIdempotency.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - DAY) } } });
  const made = await db.apiIdempotency.createMany({ data: { apiKeyId, idemKey, requestHash }, skipDuplicates: true });
  if (made.count === 1) return { kind: "new" };
  const row = await db.apiIdempotency.findUnique({ where: { apiKeyId_idemKey: { apiKeyId, idemKey } } });
  if (row && row.requestHash !== requestHash) return { kind: "error", status: 422, code: "idempotency_mismatch", message: "Esta Idempotency-Key já foi usada com outro pedido." };
  if (!row || row.status === 0) return { kind: "error", status: 409, code: "conflict", message: "O pedido com esta Idempotency-Key ainda está em andamento." };
  return { kind: "replay", status: row.status, body: row.body ?? "" };
}

/** Falha do servidor libera a chave, para o cliente poder tentar de novo. */
export async function storeResult(apiKeyId: string, idemKey: string, status: number, body: string): Promise<void> {
  if (status >= 500) await db.apiIdempotency.deleteMany({ where: { apiKeyId, idemKey } });
  else await db.apiIdempotency.updateMany({ where: { apiKeyId, idemKey }, data: { status, body } });
}

/** Avisa o cliente da API (cabeçalhos Deprecation e Sunset) sobre o que o admin marcou para sair. */
export async function sunsetHeaders(path: string): Promise<Record<string, string>> {
  const row = await db.adminSetting.findUnique({ where: { key: "api:sunset" } });
  if (!row) return {};
  const hit = (JSON.parse(row.value) as { prefix: string; date: string }[]).find((s) => path.startsWith(s.prefix));
  return hit ? { Deprecation: "true", Sunset: new Date(`${hit.date}T00:00:00-03:00`).toUTCString() } : {};
}
