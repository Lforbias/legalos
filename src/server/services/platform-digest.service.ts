/**
 * Resumo do dia para os administradores da plataforma: o que entrou, saiu e mudou nas últimas 24 h.
 * Só contagens: nenhum nome de escritório ou de pessoa. Contas de teste ficam de fora.
 */
import { db } from "@/lib/db/client";
import { getMailer, sendMailSafe } from "@/lib/mail/mailer";
import { testScope } from "./test-accounts";

const TZ = "America/Sao_Paulo";
/** A rotina roda de hora em hora; o e-mail só sai a partir desta hora (de São Paulo). */
export const DIGEST_FROM_HOUR = 8;
const PAID = ["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"];

export async function buildDigest(now = new Date()) {
  const since = new Date(now.getTime() - 86_400_000);
  const test = await testScope();
  const org = { notIn: test.orgIds };
  const user = { notIn: test.userIds };
  const window = { gte: since, lt: now };
  const real = { isTestAccount: false, deletedAt: null };
  const [newUsers, newOrgs, paid, deleted, suspended, canceled, disabled, planChanges, activeOrgs, activeLast1, pastDue, approvals, reports, locked, failedLogins, opsAlerts] = await Promise.all([
    db.user.count({ where: { id: user, createdAt: window } }),
    db.organization.count({ where: { isTestAccount: false, createdAt: window } }),
    db.billingInvoice.count({ where: { organizationId: org, status: { in: PAID }, paidAt: window } }),
    db.organization.count({ where: { isTestAccount: false, deletedAt: window } }),
    db.organization.count({ where: { ...real, suspendedAt: window } }),
    db.subscription.count({ where: { organizationId: org, status: "CANCELED", updatedAt: window } }),
    db.user.count({ where: { id: user, disabledAt: window } }),
    db.auditLog.count({ where: { action: "platform.subscription_update", organizationId: org, createdAt: window } }),
    db.organization.count({ where: { ...real, suspendedAt: null } }),
    db.auditLog.findMany({ where: { createdAt: window, AND: [{ organizationId: { not: null } }, { organizationId: org }] }, distinct: ["organizationId"], select: { organizationId: true } }),
    db.subscription.count({ where: { organizationId: org, status: "PAST_DUE" } }),
    db.changeProposal.count({ where: { status: "PENDING" } }),
    db.feedbackReport.count({ where: { organizationId: org, status: "OPEN" } }),
    db.user.count({ where: { id: user, lockedUntil: { gt: now } } }),
    db.auditLog.count({ where: { action: "auth.login", result: { not: "SUCCESS" }, createdAt: window, OR: [{ userId: null }, { userId: user }] } }),
    db.opsAlert.count(),
  ]);
  return {
    entrou: [["Cadastros de usuários", newUsers], ["Escritórios novos", newOrgs], ["Pagamentos confirmados", paid]],
    saiu: [["Escritórios excluídos", deleted], ["Escritórios suspensos", suspended], ["Assinaturas canceladas", canceled], ["Usuários desativados", disabled]],
    mudou: [["Planos ou situações alterados pela administração", planChanges], ["Escritórios ativos hoje", activeOrgs], ["Escritórios que usaram o sistema", activeLast1.length]],
    atencao: [["Assinaturas com pagamento em atraso", pastDue], ["Mudanças esperando aprovação", approvals], ["Reportes abertos", reports], ["Contas bloqueadas", locked], ["Logins com falha", failedLogins], ["Avisos de sistema em aberto", opsAlerts]],
  } as Record<"entrou" | "saiu" | "mudou" | "atencao", [string, number][]>;
}

function digestText(d: Awaited<ReturnType<typeof buildDigest>>, day: string): string {
  const base = process.env.APP_URL?.replace(/\/+$/, "") ?? "";
  const block = (title: string, rows: [string, number][]) => [title, ...rows.map(([label, n]) => `- ${label}: ${n.toLocaleString("pt-BR")}`), ""];
  const todo = d.atencao.filter(([, n]) => n > 0);
  return [
    `Resumo de ${day.split("-").reverse().join("/")} (últimas 24 horas).`, "",
    ...block("Entrou", d.entrou), ...block("Saiu", d.saiu), ...block("Mudou", d.mudou),
    ...(todo.length ? block("Pede sua atenção", todo) : ["Nada pendente agora.", ""]),
    `Abrir o painel: ${base}/admin`, "", "E-mail automático, não responda. Para desligar, use a Visão geral do painel.",
  ].join("\n");
}

export type DigestResult = { sent: number; skipped: boolean; reason?: "desligado" | "cedo" | "ja_enviado" | "sem_email" | "falhou" };

export async function runDailyDigest(now = new Date()): Promise<DigestResult> {
  const skip = (reason: DigestResult["reason"]): DigestResult => ({ sent: 0, skipped: true, reason });
  const s = await db.platformMetricsSettings.findUnique({ where: { id: "default" } });
  if (!s?.dailyDigestEnabled) return skip("desligado");
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(now);
  if (Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(now)) < DIGEST_FROM_HOUR) return skip("cedo");
  if (s.dailyDigestSentOn === day) return skip("ja_enviado");
  if (!getMailer().delivers) return skip("sem_email");

  const text = digestText(await buildDigest(now), day);
  const admins = await db.platformAdmin.findMany({ where: { user: { disabledAt: null } }, select: { user: { select: { email: true } } } });
  // o dia é "reservado" antes do envio: duas rodadas simultâneas não mandam o mesmo resumo
  const claim = await db.platformMetricsSettings.updateMany({ where: { id: "default", OR: [{ dailyDigestSentOn: null }, { dailyDigestSentOn: { not: day } }] }, data: { dailyDigestSentOn: day } });
  if (!claim.count) return skip("ja_enviado");
  let sent = 0;
  for (const a of admins) if ((await sendMailSafe({ to: a.user.email, subject: "[LegalOS] Resumo do dia", text })).delivered) sent++;
  if (!sent) {
    await db.platformMetricsSettings.updateMany({ where: { id: "default", dailyDigestSentOn: day }, data: { dailyDigestSentOn: s.dailyDigestSentOn } });
    return skip("falhou");
  }
  return { sent, skipped: false };
}
