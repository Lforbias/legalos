import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { assertCan, type TenantContext } from "@/server/context";
import { notify } from "./notification.service";

/**
 * Queda da conexão por QR-Code: avisa dentro do sistema quem pode religar, só se ela durar mais que a tolerância,
 * e a hora do último recebimento de cada número. A API da Meta não tem sessão que caia.
 */
const graceMs = () => Math.max(0, Number(process.env.WHATSAPP_DOWN_ALERT_MS ?? 5 * 60_000));
/** Conexão instável: no máximo um aviso por número neste intervalo. */
const cooldownMs = () => Math.max(0, Number(process.env.WHATSAPP_DOWN_COOLDOWN_MS ?? 60 * 60_000));

const g = globalThis as unknown as { __waDownTimers?: Map<string, ReturnType<typeof setTimeout>> };
const timers = (g.__waDownTimers ??= new Map());

function disarm(accountId: string) {
  clearTimeout(timers.get(accountId));
  timers.delete(accountId);
}

function arm(accountId: string, ms: number) {
  disarm(accountId);
  const t = setTimeout(() => void alertIfStillDown(accountId).catch((e) => logger.warn("whatsapp.down_alert_failed", { accountId, error: e instanceof Error ? e.message : String(e) })), ms);
  t.unref?.();
  timers.set(accountId, t);
}

/** Registra o começo da queda (chamar ANTES de mudar o estado). Só vale para número que já chegou a conectar. */
export async function markDown(accountId: string): Promise<void> {
  await db.whatsappAccount.updateMany({ where: { id: accountId, provider: "QR", qrPhone: { not: null }, OR: [{ downSince: null }, { qrState: "CONNECTED" }] }, data: { downSince: new Date() } });
}

/** Por que avisar na hora: não adianta esperar a tolerância. */
const IMMEDIATE = {
  logout: "A sessão saiu do aparelho. Leia o QR-Code novamente.",
  off: "A conexão por QR-Code está desligada neste servidor. Nenhuma mensagem está sendo recebida.",
};

/** Começa a contar a tolerância (ou avisa na hora, com o motivo). */
export async function watchDown(accountId: string, now?: keyof typeof IMMEDIATE): Promise<void> {
  if (now) return alertIfStillDown(accountId, now);
  if (timers.has(accountId)) return;
  const a = await db.whatsappAccount.findUnique({ where: { id: accountId }, select: { downSince: true } });
  if (a?.downSince) arm(accountId, Math.max(0, a.downSince.getTime() + graceMs() - Date.now()));
}

/** Voltou, ou foi desconectado de propósito. */
export async function clearDown(accountId: string): Promise<void> {
  disarm(accountId);
  await db.whatsappAccount.updateMany({ where: { id: accountId, downSince: { not: null } }, data: { downSince: null } });
}

export async function alertIfStillDown(accountId: string, immediate?: keyof typeof IMMEDIATE): Promise<void> {
  disarm(accountId);
  const a = await db.whatsappAccount.findUnique({ where: { id: accountId }, select: { organizationId: true, label: true, provider: true, enabled: true, qrState: true, downSince: true, downAlertedAt: true } });
  if (!a?.downSince || !a.enabled || a.provider !== "QR") return;
  if (a.qrState === "CONNECTED") return clearDown(accountId);
  if (a.downAlertedAt && a.downAlertedAt >= a.downSince) return; // esta queda já foi avisada
  if (!immediate) {
    const wait = Math.max(a.downSince.getTime() + graceMs(), a.downAlertedAt ? a.downAlertedAt.getTime() + cooldownMs() : 0) - Date.now();
    if (wait > 0) return arm(accountId, wait);
  }
  const claimed = await db.whatsappAccount.updateMany({ where: { id: accountId, downSince: a.downSince, downAlertedAt: a.downAlertedAt }, data: { downAlertedAt: new Date() } });
  if (claimed.count !== 1) return;
  const members = await db.membership.findMany({ where: { organizationId: a.organizationId, status: "ACTIVE", user: { disabledAt: null }, role: { permissions: { has: "whatsapp:manage" } } }, select: { userId: true } });
  await notify(members.map(({ userId }) => ({
    organizationId: a.organizationId, userId, kind: "whatsapp.disconnected",
    title: `WhatsApp desconectado: ${a.label}`,
    body: immediate ? IMMEDIATE[immediate] : "Nenhuma mensagem está sendo recebida. Confira o celular e a conexão.",
    link: "/atendimento/configuracoes",
    dedupeKey: `whatsapp.down:${accountId}:${a.downSince!.getTime()}:${userId}`,
  })));
}

export type NumberConnection = { id: string; label: string; displayPhone: string | null; provider: "META" | "QR"; isPrimary: boolean; enabled: boolean; connected: boolean | null; state: string | null; downSince: string | null; lastReceivedAt: string | null };

/** Situação de cada número, para a tela. `connected` é nulo na Meta (não há sessão para cair). */
export async function connectionOverview(ctx: TenantContext): Promise<NumberConnection[]> {
  assertCan(ctx, "whatsapp:read");
  const rows = await db.whatsappAccount.findMany({
    where: { organizationId: ctx.organizationId },
    orderBy: [{ isPrimary: "desc" }, { label: "asc" }],
    select: { id: true, label: true, displayPhone: true, provider: true, isPrimary: true, enabled: true, qrState: true, downSince: true, lastReceivedAt: true },
  });
  return rows.map((r) => {
    const qr = r.provider === "QR";
    return {
      id: r.id, label: r.label, displayPhone: r.displayPhone, provider: qr ? "QR" : "META", isPrimary: r.isPrimary, enabled: r.enabled,
      connected: qr ? r.enabled && r.qrState === "CONNECTED" : null, state: qr ? r.qrState : null,
      downSince: qr ? (r.downSince?.toISOString() ?? null) : null, lastReceivedAt: r.lastReceivedAt?.toISOString() ?? null,
    };
  });
}
