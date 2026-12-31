/**
 * "Chave vazada se desliga": revoga na hora uma chave de API exposta (`lgos_<8 hex>_<43 caracteres>`) e avisa
 * os donos do escritório e quem criou a chave. Dois caminhos: a própria chave no endpoint público (quem a
 * encontrou não precisa de conta) e a ação manual do dono da plataforma. Não há varredura automática de
 * sites de terceiros: isso depende de parceria externa.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { product } from "@/config/product";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { renderMail } from "@/lib/mail/layout";
import { ValidationError } from "@/lib/permissions/check";
import type { RequestMeta } from "@/server/context";
import { audit } from "./audit.service";
import { enqueueMail } from "./mail-outbox.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

const FULL_RE = /lgos_([0-9a-f]{8})_([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/;
const PREFIX_RE = /lgos_([0-9a-f]{8})(?![0-9a-f])/;

export type LeakResult = { organizationName: string; alreadyRevoked: boolean; notified: number };

async function revoke(keyId: string, via: "self" | "admin", meta: RequestMeta, actorUserId?: string): Promise<LeakResult> {
  const changed = await db.apiKey.updateMany({ where: { id: keyId, revokedAt: null }, data: { revokedAt: new Date(), revokedById: actorUserId ?? null } });
  const key = await db.apiKey.findUniqueOrThrow({ where: { id: keyId }, select: { name: true, createdById: true, organizationId: true, organization: { select: { name: true } } } });
  if (changed.count !== 1) return { organizationName: key.organization.name, alreadyRevoked: true, notified: 0 };
  await audit({ action: "apikey.revoke_leaked", organizationId: key.organizationId, userId: actorUserId, resourceType: "api_key", resourceId: keyId, metadata: { via }, meta });

  // o aviso nunca desfaz nem esconde a revogação
  let notified = 0;
  try {
    const members = await db.membership.findMany({
      where: { organizationId: key.organizationId, status: "ACTIVE", user: { disabledAt: null }, OR: [{ role: { key: "OWNER" } }, ...(key.createdById ? [{ userId: key.createdById }] : [])] },
      select: { user: { select: { name: true, email: true } } },
    });
    for (const { user } of members) {
      const mail = renderMail({
        title: `Olá, ${user.name}`,
        paragraphs: [
          `A chave de API "${key.name}" do escritório ${key.organization.name} foi desativada porque apareceu exposta.`,
          `Os sistemas que usavam essa chave pararam de funcionar. Crie uma nova em Integrações e troque onde for usada.`,
          `Depois, confira onde a chave ficou visível (código, mensagem, planilha) e apague.`,
        ],
      });
      const r = await enqueueMail({ organizationId: key.organizationId, kind: "api_key_leaked", to: user.email, subject: `Chave de API desativada — ${product.name}`, text: mail.text, html: mail.html, dedupeKey: `key-leak:${keyId}:${user.email}` });
      if (r.queued) notified++;
    }
  } catch (e) {
    logger.error("apikey.leak_notify_failed", { keyId, error: e instanceof Error ? e.message : String(e) });
  }
  return { organizationName: key.organization.name, alreadyRevoked: false, notified };
}

/** Quem tem a chave inteira pode desligá-la (já poderia usá-la; desligar é a ação segura). `null` = chave desconhecida. */
export async function reportLeakedToken(text: string, meta: RequestMeta = {}): Promise<LeakResult | null> {
  const m = FULL_RE.exec(text);
  if (!m) return null;
  const key = await db.apiKey.findUnique({ where: { prefix: m[1]! }, select: { id: true, keyHash: true } });
  const given = Buffer.from(createHash("sha256").update(m[2]!).digest("hex"));
  const real = Buffer.from(key?.keyHash ?? "0".repeat(64));
  if (given.length !== real.length || !timingSafeEqual(given, real) || !key) return null;
  return revoke(key.id, "self", meta);
}

/** Ação manual do dono: aceita o texto onde a chave apareceu, a chave inteira ou só o começo (`lgos_1a2b3c4d`). */
export async function revokeLeakedKeyAsPlatform(pc: PlatformCtx, text: string): Promise<LeakResult> {
  await assertPlatform(pc);
  const m = PREFIX_RE.exec(text);
  if (!m) throw new ValidationError("Cole a chave encontrada (começa com lgos_).");
  const key = await db.apiKey.findUnique({ where: { prefix: m[1]! }, select: { id: true } });
  if (!key) throw new ValidationError("Nenhuma chave deste sistema começa assim.");
  return revoke(key.id, "admin", pc.meta, pc.userId);
}
