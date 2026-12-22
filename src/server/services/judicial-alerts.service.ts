import { db } from "@/lib/db/client";
import { plainRobotMessage } from "./central-judicial.service";
import { logger } from "@/lib/logging/logger";
import { dateToYmd, diffDays, formatYmd, todayYmd } from "@/lib/dates/ymd";
import { renderMail } from "@/lib/mail/layout";
import { enqueueMail } from "./mail-outbox.service";
import { notify } from "./notification.service";
import { sendToSub, setup as pushReady } from "./push.service";
import { isBusinessDay, noticeFollowup } from "./notice-followup.service";
import type { TenantContext } from "@/server/context";

/**
 * Avisos judiciais (rotina a cada 15 min, idempotente por dedupeKey):
 *  1. intimação/publicação nova num processo → responsável(is) do processo (no sistema, no celular e por e-mail);
 *  2. movimentação nova do tribunal (ocorrida nos últimos dias) → responsável(is), no sistema e no celular;
 *  3. problema de captura (robô parado, login do tribunal recusado) → quem administra as integrações;
 *  4. às 8h (hora do escritório) → resumo diário por e-mail;
 *  5. dias úteis: publicação sem destino além do limite sobe a quem administra (8h–18h) e, às 18h, o fechamento do dia.
 * O aviso no celular é genérico (sem cliente nem número), como os de prazo.
 */

const NOTICE_WINDOW_MS = 6 * 3600_000;
const MOVEMENT_MAX_AGE_DAYS = 3;
const STALL_MS = 20 * 60_000;
const DIGEST_HOUR = 8;
const CLOSING_HOUR = 18;
const PROBLEM_STATUSES = ["FAILED", "ERROR", "NEEDS_ACTION"];

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const localHour = (tz: string, now: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hour12: false }).format(now)) % 24;

type Prefs = { noticeAlerts: boolean; dailyDigest: boolean; emailAlerts: boolean };
const DEFAULT_PREFS: Prefs = { noticeAlerts: true, dailyDigest: true, emailAlerts: true };

export type JudicialAlertsResult = { orgs: number; whatsapp: number; noticeAlerts: number; movementAlerts: number; adminAlerts: number; stalledAlerts: number; closings: number; digests: number; emails: number; pushes: number; mailDriver: boolean };

async function prefsFor(organizationId: string, userIds: string[]): Promise<Map<string, Prefs>> {
  if (!userIds.length) return new Map();
  const rows = await db.pushPreference.findMany({ where: { organizationId, userId: { in: userIds } }, select: { userId: true, noticeAlerts: true, dailyDigest: true, emailAlerts: true } });
  return new Map(rows.map((r) => [r.userId, { noticeAlerts: r.noticeAlerts, dailyDigest: r.dailyDigest, emailAlerts: r.emailAlerts }]));
}

/** Pessoas ativas do escritório que administram as integrações (ou donas). */
export async function integrationAdmins(organizationId: string) {
  const ms = await db.membership.findMany({
    where: { organizationId, status: "ACTIVE", user: { disabledAt: null }, OR: [{ role: { permissions: { has: "integrations:manage" } } }, { role: { key: "OWNER" } }] },
    select: { userId: true, user: { select: { email: true, name: true } } },
  });
  return ms.map((m) => ({ userId: m.userId, email: m.user.email, name: m.user.name }));
}

async function pushOnce(organizationId: string, userId: string, dedupeKey: string, title: string, body: string, url: string, tz: string, now: Date): Promise<number> {
  if (!pushReady()) return 0;
  const h = localHour(tz, now);
  if (h < 7 || h >= 21) return 0;
  const org = await db.pushSettings.findUnique({ where: { organizationId }, select: { enabled: true } });
  if (!org?.enabled) return 0;
  if (await db.pushDelivery.findFirst({ where: { userId, dedupeKey }, select: { userId: true } })) return 0;
  const subs = await db.pushSubscription.findMany({ where: { organizationId, userId }, select: { id: true, endpoint: true, p256dh: true, auth: true, failures: true } });
  let ok = 0;
  for (const s of subs) if ((await sendToSub(s, { title, body, url, tag: "legalos-judicial" })) === "ok") ok++;
  if (ok) await db.pushDelivery.createMany({ data: [{ userId, dedupeKey }], skipDuplicates: true });
  return ok;
}

async function mail(organizationId: string, to: string | null | undefined, dedupeKey: string, subject: string, content: Parameters<typeof renderMail>[0]): Promise<number> {
  if (!to) return 0;
  const r = renderMail(content);
  const q = await enqueueMail({ organizationId, kind: "judicial_alert", to, subject: subject.slice(0, 180), text: r.text, html: r.html, dedupeKey });
  return q.queued ? 1 : 0;
}

/**
 * Responsáveis de cada processo (ou quem cadastrou, se ninguém foi marcado). Só conta quem segue ativo no escritório:
 * ex-membro ou suspenso continua na equipe do processo, mas não recebe nada. Sem ninguém ativo, vai para quem administra
 * o escritório (que enxerga também os processos sigilosos), marcado com `orphan`.
 */
async function responsiblesOf(organizationId: string, caseIds: string[]) {
  const map = new Map<string, { userId: string; email: string | null; orphan?: boolean }[]>();
  if (!caseIds.length) return map;
  const active = { disabledAt: null, memberships: { some: { organizationId, status: "ACTIVE" as const } } };
  const cases = await db.case.findMany({
    where: { organizationId, id: { in: caseIds } },
    select: { id: true, createdById: true, members: { where: { role: "RESPONSIBLE", user: active }, select: { userId: true, user: { select: { email: true } } } } },
  });
  const fallbackIds = cases.filter((c) => !c.members.length && c.createdById).map((c) => c.createdById!);
  const fallback = fallbackIds.length ? await db.user.findMany({ where: { id: { in: fallbackIds }, ...active }, select: { id: true, email: true } }) : [];
  const fb = new Map(fallback.map((u) => [u.id, u.email]));
  let admins: { userId: string; email: string | null; orphan: boolean }[] | null = null;
  for (const c of cases) {
    let list: { userId: string; email: string | null; orphan?: boolean }[] = c.members.length ? c.members.map((m) => ({ userId: m.userId, email: m.user.email })) : c.createdById && fb.has(c.createdById) ? [{ userId: c.createdById, email: fb.get(c.createdById) ?? null }] : [];
    if (!list.length) {
      admins ??= (await db.membership.findMany({
        where: { organizationId, status: "ACTIVE", user: { disabledAt: null }, OR: [{ role: { permissions: { has: "organization:manage" } } }, { role: { key: "OWNER" } }] },
        select: { userId: true, user: { select: { email: true } } },
      })).map((m) => ({ userId: m.userId, email: m.user.email, orphan: true }));
      list = admins;
    }
    map.set(c.id, list);
  }
  return map;
}

/** Publicação nova → WhatsApp de quem ligou a opção (7h–21h; idempotente por publicação e pessoa). */
async function whatsappAsks(org: { id: string; timezone: string }, now: Date, out: JudicialAlertsResult) {
  const h = localHour(org.timezone, now);
  if (h < 7 || h >= 21) return;
  const wanted = await db.pushPreference.findMany({ where: { organizationId: org.id, whatsappNotices: true, whatsappPhone: { not: null } }, select: { userId: true } });
  if (!wanted.length) return;
  const notices = await db.courtNotice.findMany({
    where: { organizationId: org.id, deletedAt: null, caseId: { not: null }, createdAt: { gte: new Date(now.getTime() - 14 * 3600_000) }, status: { in: ["NEW", "DISTRIBUTED"] }, duplicateOfId: null },
    select: { id: true, caseId: true }, take: 200,
  });
  if (!notices.length) return;
  const resp = await responsiblesOf(org.id, [...new Set(notices.map((n) => n.caseId!))]);
  const ok = new Set(wanted.map((w) => w.userId));
  const { sendNoticeAsk } = await import("./notice-whatsapp.service");
  for (const n of notices) for (const r of resp.get(n.caseId!) ?? []) if (!r.orphan && ok.has(r.userId) && (await sendNoticeAsk(org.id, n.id, r.userId, now)) === "SENT") out.whatsapp++;
}

async function noticeAndMovementAlerts(org: { id: string; timezone: string }, now: Date, out: JudicialAlertsResult) {
  const since = new Date(now.getTime() - NOTICE_WINDOW_MS);
  const notices = await db.courtNotice.findMany({
    where: { organizationId: org.id, deletedAt: null, caseId: { not: null }, createdAt: { gte: since }, status: { in: ["NEW", "DISTRIBUTED"] } },
    select: { id: true, title: true, caseId: true, caseNumber: true, court: true, courtCode: true, sourceSystem: true, case: { select: { title: true, number: true } } },
    take: 300,
  });
  const movFloor = new Date(now.getTime() - MOVEMENT_MAX_AGE_DAYS * 24 * 3600_000);
  const movements = await db.caseEvent.findMany({
    where: { organizationId: org.id, kind: "COURT_MOVEMENT", createdAt: { gte: since }, occurredAt: { gte: movFloor } },
    orderBy: { occurredAt: "desc" },
    select: { id: true, caseId: true, title: true, case: { select: { title: true, number: true } } },
    take: 500,
  });
  const caseIds = [...new Set([...notices.map((n) => n.caseId!), ...movements.map((m) => m.caseId)])];
  if (!caseIds.length) return;
  const resp = await responsiblesOf(org.id, caseIds);
  const prefs = await prefsFor(org.id, [...new Set([...resp.values()].flat().map((r) => r.userId))]);

  for (const n of notices) {
    const kind = n.sourceSystem === "pje" || n.sourceSystem === "eproc" ? "Intimação" : "Publicação";
    const proc = n.case?.number ?? n.caseNumber ?? "";
    for (const r of resp.get(n.caseId!) ?? []) {
      const p = prefs.get(r.userId) ?? DEFAULT_PREFS;
      if (!p.noticeAlerts) continue;
      const created = await notify({ organizationId: org.id, userId: r.userId, kind: "judicial.notice", title: `${kind} nova: ${n.case?.title ?? proc}`.slice(0, 200), body: [r.orphan ? "Processo sem responsável ativo" : null, proc, n.courtCode ?? n.court, n.title].filter(Boolean).join(" · "), link: `/escritorio/juridico/publicacoes/${n.id}`, dedupeKey: `judicial-notice:${n.id}:${r.userId}` });
      if (!created) continue;
      out.noticeAlerts++;
      out.pushes += await pushOnce(org.id, r.userId, `judicial-notice:${n.id}`, `LegalOS: ${kind.toLowerCase()} nova`, "Chegou uma comunicação num processo seu. Toque para ver.", `/escritorio/juridico/publicacoes/${n.id}`, org.timezone, now);
      if (p.emailAlerts) out.emails += await mail(org.id, r.email, `judicial-notice:${n.id}:${r.userId}`, `${kind} nova — processo ${proc}`, {
        title: `${kind} nova num processo seu`,
        paragraphs: [`Processo: ${proc}${n.case?.title ? ` (${n.case.title})` : ""}`, `Tribunal: ${n.courtCode ?? n.court ?? "—"}`, `Assunto: ${n.title}`, ...(r.orphan ? ["Este processo está sem responsável ativo: você recebeu porque administra o escritório. Defina um responsável."] : []), "Abra no LegalOS para ler, criar o prazo e marcar como tratada."],
        button: { label: "Abrir no LegalOS", url: `${appUrl()}/escritorio/juridico/publicacoes/${n.id}` },
      });
    }
  }

  const byCase = new Map<string, typeof movements>();
  for (const m of movements) byCase.set(m.caseId, [...(byCase.get(m.caseId) ?? []), m]);
  for (const [caseId, list] of byCase) {
    const first = list[0]!;
    for (const r of resp.get(caseId) ?? []) {
      const p = prefs.get(r.userId) ?? DEFAULT_PREFS;
      if (!p.noticeAlerts) continue;
      const created = await notify({ organizationId: org.id, userId: r.userId, kind: "judicial.movement", title: `${list.length > 1 ? `${list.length} movimentações novas` : "Movimentação nova"}: ${first.case.title}`.slice(0, 200), body: [first.case.number, first.title].filter(Boolean).join(" · "), link: `/processos/${caseId}`, dedupeKey: `judicial-movement:${first.id}:${r.userId}` });
      if (!created) continue;
      out.movementAlerts++;
      out.pushes += await pushOnce(org.id, r.userId, `judicial-movement:${first.id}`, "LegalOS: movimentação nova", "Um processo seu andou no tribunal. Toque para ver.", `/processos/${caseId}`, org.timezone, now);
    }
  }
}

/** Problemas de captura que quem administra precisa resolver. */
export async function captureProblems(organizationId: string, now: Date) {
  const [stalled, accesses] = await Promise.all([
    db.robotJob.findFirst({ where: { organizationId, status: "QUEUED", runAfter: { lt: new Date(now.getTime() - STALL_MS) } }, orderBy: { runAfter: "asc" }, select: { id: true, runAfter: true } }),
    db.portalAccess.findMany({ where: { organizationId, enabled: true, status: { in: PROBLEM_STATUSES } }, select: { id: true, label: true, status: true, statusMessage: true, statusAt: true } }),
  ]);
  return { stalled, accesses };
}

async function adminAlerts(org: { id: string; timezone: string }, now: Date, out: JudicialAlertsResult) {
  const { stalled, accesses } = await captureProblems(org.id, now);
  if (!stalled && !accesses.length) return;
  const admins = await integrationAdmins(org.id);
  const prefs = await prefsFor(org.id, admins.map((a) => a.userId));
  const today = todayYmd(org.timezone, now);
  const items: { key: string; title: string; body: string }[] = [];
  if (stalled) items.push({ key: `robot-stalled:${org.id}:${today}`, title: "Robô dos tribunais parado", body: `Há trabalho na fila desde ${formatYmd(dateToYmd(stalled.runAfter))} sem começar. Nenhum tribunal está sendo atualizado até o serviço do robô voltar.` });
  for (const a of accesses) items.push({ key: `access-problem:${a.id}:${a.statusAt?.toISOString() ?? a.status}`, title: `Tribunal com problema: ${a.label}`, body: plainRobotMessage(a.statusMessage) || "O login no tribunal precisa de atenção." });
  for (const it of items) {
    for (const a of admins) {
      const created = await notify({ organizationId: org.id, userId: a.userId, kind: "judicial.capture_problem", title: it.title, body: it.body, link: "/escritorio/juridico/fontes", dedupeKey: `${it.key}:${a.userId}` });
      if (!created) continue;
      out.adminAlerts++;
      if ((prefs.get(a.userId) ?? DEFAULT_PREFS).emailAlerts) out.emails += await mail(org.id, a.email, `${it.key}:${a.userId}`, it.title, { title: it.title, paragraphs: [it.body, "Enquanto isso, intimações e andamentos deste tribunal podem não chegar ao LegalOS."], button: { label: "Abrir Fontes e conexões", url: `${appUrl()}/escritorio/juridico/fontes` } });
    }
  }
}

/** Cobrança das publicações paradas e fechamento do dia, para quem administra (um aviso de cada por dia útil). */
async function followupAlerts(org: { id: string; timezone: string }, now: Date, out: JudicialAlertsResult) {
  const h = localHour(org.timezone, now);
  const today = todayYmd(org.timezone, now);
  if (h < DIGEST_HOUR || !isBusinessDay(today)) return;
  const closing = h >= CLOSING_HOUR;
  const admins = await db.membership.findMany({
    where: { organizationId: org.id, status: "ACTIVE", user: { disabledAt: null }, OR: [{ role: { permissions: { has: "organization:manage" } } }, { role: { key: "OWNER" } }] },
    select: { userId: true, user: { select: { email: true } }, role: { select: { permissions: true } } },
  });
  const prefs = await prefsFor(org.id, admins.map((a) => a.userId));
  const kind = closing ? "judicial.closing" : "judicial.stalled";
  const link = "/escritorio/juridico/publicacoes";
  for (const a of admins) {
    const key = `${kind}:${org.id}:${today}:${a.userId}`;
    if (await db.notification.findFirst({ where: { organizationId: org.id, userId: a.userId, dedupeKey: key }, select: { id: true } })) continue;
    const ctx = { organizationId: org.id, userId: a.userId, timezone: org.timezone, permissions: new Set(a.role.permissions) } as unknown as TenantContext;
    if (!ctx.permissions.has("cases:read")) continue;
    const f = await noticeFollowup(ctx, now);
    if (closing ? !(f.received || f.treated || f.pending) : !f.stalledTotal) continue;
    const summary = `Recebidas hoje: ${f.received} · tratadas hoje: ${f.treated} · faltam: ${f.pending}`;
    const title = closing ? `Fechamento de ${formatYmd(today)}: faltam ${f.pending} publicação(ões)` : `${f.stalledTotal} publicação(ões) parada(s) há mais de ${f.limitDays} dia(s) útil(eis)`;
    const list = f.stalled.map((n) => `• ${n.caseNumber ?? n.caseTitle ?? "sem processo"} — ${n.title} (chegou ${formatYmd(n.arrivedOn)}; ${n.responsible ?? "sem responsável"})`.slice(0, 260));
    const created = await notify({ organizationId: org.id, userId: a.userId, kind, title, body: closing ? `${summary}${f.stalledTotal ? ` · paradas: ${f.stalledTotal}` : ""}` : "Sem prazo, tarefa nem ciência. Toque para ver e cobrar o responsável.", link, dedupeKey: key });
    if (!created) continue;
    if (closing) out.closings++;
    else out.stalledAlerts++;
    const p = prefs.get(a.userId) ?? DEFAULT_PREFS;
    if (!p.emailAlerts || (closing && !p.dailyDigest)) continue;
    out.emails += await mail(org.id, a.user.email, key, title, {
      title,
      paragraphs: [...(closing ? [summary] : []), ...(list.length ? [f.stalledTotal > list.length ? `Paradas (as ${list.length} mais antigas de ${f.stalledTotal}):` : "Paradas:", ...list] : []), "Tratada é a publicação com prazo, tarefa ou compromisso criado, ou marcada como tratada ou descartada."],
      button: { label: "Abrir a Central Judicial", url: `${appUrl()}${link}` },
    });
  }
}

/** Resumo diário de uma pessoa (vazio quando não há nada). Exportado para teste. */
export async function digestFor(organizationId: string, userId: string, tz: string, now: Date, isAdmin: boolean) {
  const today = todayYmd(tz, now);
  const week = new Date(`${today}T00:00:00Z`);
  week.setUTCDate(week.getUTCDate() + 7);
  const yesterday = new Date(now.getTime() - 24 * 3600_000);
  const mine = { members: { some: { userId, role: "RESPONSIBLE" as const } } };
  const [openNotices, newNotices, deadlines, tasks, problems] = await Promise.all([
    db.courtNotice.findMany({ where: { organizationId, deletedAt: null, status: { in: ["NEW", "DISTRIBUTED"] }, case: mine }, orderBy: { createdAt: "desc" }, take: 10, select: { id: true, title: true, caseNumber: true, createdAt: true, case: { select: { title: true } } } }),
    db.courtNotice.count({ where: { organizationId, deletedAt: null, status: { in: ["NEW", "DISTRIBUTED"] }, createdAt: { gte: yesterday }, case: mine } }),
    db.deadline.findMany({ where: { organizationId, status: { in: ["DRAFT", "VALIDATED"] }, dueDate: { lte: week }, OR: [{ responsibleId: userId }, { responsibleId: null, createdById: userId }] }, orderBy: { dueDate: "asc" }, take: 15, select: { title: true, dueDate: true, status: true, case: { select: { title: true } } } }),
    db.task.count({ where: { organizationId, deletedAt: null, assigneeId: userId, status: { in: ["TODO", "IN_PROGRESS", "WAITING"] }, dueDate: { lte: new Date(`${today}T23:59:59Z`) } } }),
    isAdmin ? captureProblems(organizationId, now) : Promise.resolve(null),
  ]);
  const totalOpen = openNotices.length;
  const lines: string[] = [];
  if (totalOpen) {
    lines.push(`Intimações/publicações a tratar nos seus processos: ${newNotices} nova(s) desde ontem${totalOpen >= 10 ? "; mostrando as 10 mais recentes" : ""}.`);
    for (const n of openNotices) lines.push(`• ${n.caseNumber ?? n.case?.title ?? "—"} — ${n.title}`.slice(0, 220));
  }
  if (deadlines.length) {
    lines.push("Prazos seus vencidos ou vencendo nos próximos 7 dias:");
    for (const d of deadlines) {
      const due = dateToYmd(d.dueDate);
      const left = diffDays(due, today);
      lines.push(`• ${formatYmd(due)}${left < 0 ? " (VENCIDO)" : left === 0 ? " (HOJE)" : ""} — ${d.title}${d.status === "DRAFT" ? " [a validar]" : ""}`.slice(0, 220));
    }
  }
  if (tasks) lines.push(`Tarefas para hoje ou atrasadas: ${tasks}.`);
  if (problems && (problems.stalled || problems.accesses.length)) {
    lines.push("Captura dos tribunais com problema:");
    if (problems.stalled) lines.push("• O robô dos tribunais está parado (trabalho na fila sem começar).");
    for (const a of problems.accesses) lines.push(`• ${a.label}: ${(plainRobotMessage(a.statusMessage) || "precisa de atenção").slice(0, 160)}`);
  }
  return { lines, counts: { notices: newNotices, deadlines: deadlines.length, tasks } };
}

async function digests(org: { id: string; timezone: string }, now: Date, out: JudicialAlertsResult) {
  if (localHour(org.timezone, now) !== DIGEST_HOUR) return;
  const today = todayYmd(org.timezone, now);
  const members = await db.membership.findMany({ where: { organizationId: org.id, status: "ACTIVE", user: { disabledAt: null } }, select: { userId: true, user: { select: { email: true, name: true } } } });
  const prefs = await prefsFor(org.id, members.map((m) => m.userId));
  const admins = new Set((await integrationAdmins(org.id)).map((a) => a.userId));
  for (const m of members) {
    if (!m.user.email || !(prefs.get(m.userId) ?? DEFAULT_PREFS).dailyDigest) continue;
    const key = `digest:${m.userId}:${org.id}:${today}`;
    if (await db.mailOutbox.findFirst({ where: { dedupeKey: key }, select: { id: true } })) continue;
    const d = await digestFor(org.id, m.userId, org.timezone, now, admins.has(m.userId));
    if (!d.lines.length) continue;
    const sent = await mail(org.id, m.user.email, key, `Seu dia no LegalOS — ${formatYmd(today)}`, {
      title: `Bom dia${m.user.name ? `, ${m.user.name.split(" ")[0]}` : ""}. Seu resumo de ${formatYmd(today)}`,
      paragraphs: d.lines,
      button: { label: "Abrir a Central Judicial", url: `${appUrl()}/escritorio/juridico/publicacoes` },
      footer: "LegalOS — resumo diário automático. Para não receber, desligue em Minha conta › Avisos.",
    });
    out.digests += sent;
    out.emails += sent;
  }
}

export async function runJudicialAlerts(now: Date = new Date()): Promise<JudicialAlertsResult> {
  const { getMailer } = await import("@/lib/mail/mailer");
  const out: JudicialAlertsResult = { orgs: 0, whatsapp: 0, noticeAlerts: 0, movementAlerts: 0, adminAlerts: 0, stalledAlerts: 0, closings: 0, digests: 0, emails: 0, pushes: 0, mailDriver: getMailer().delivers };
  const orgs = await db.organization.findMany({ where: { deletedAt: null, suspendedAt: null }, select: { id: true, timezone: true } });
  for (const org of orgs) {
    out.orgs++;
    for (const step of [noticeAndMovementAlerts, whatsappAsks, adminAlerts, followupAlerts, digests]) {
      try {
        await step(org, now, out);
      } catch (e) {
        logger.warn("judicial_alerts.step_failed", { organizationId: org.id, step: step.name, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  return out;
}

