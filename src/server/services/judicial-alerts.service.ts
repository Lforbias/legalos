import { db } from "@/lib/db/client";
import { plainRobotMessage, staleEprocNotices, staleNoticesDetail } from "./central-judicial.service";
import { logger } from "@/lib/logging/logger";
import { dateToYmd, diffDays, formatYmd, todayYmd } from "@/lib/dates/ymd";
import { renderMail } from "@/lib/mail/layout";
import { enqueueMail } from "./mail-outbox.service";
import { notify } from "./notification.service";
import { sendToSub, setup as pushReady } from "./push.service";
import { isBusinessDay, noticeFollowup } from "./notice-followup.service";
import type { TenantContext } from "@/server/context";
import { evolutionJudicialLoginEnabled } from "@/lib/evolution-judicial-login";
import { plural } from "@/lib/format/plural";
import { CLIENT_MONITOR_INTERVAL_MS } from "@/lib/djen/client";
import { lastRobotHeartbeat, ROBOT_DEAD_MS } from "@/server/job-runs";
import { runCertificateExpiryCheck } from "./certificate.service";
import { coverageOverview } from "./court-linkage.service";

/**
 * Avisos judiciais (rotina a cada 15 min, idempotente por dedupeKey):
 *  1. intimação/publicação nova num processo → responsável(is) do processo (no sistema, no celular e por e-mail);
 *  2. movimentação nova do tribunal (ocorrida nos últimos dias) → responsável(is), no sistema e no celular;
 *  3. problema de captura (robô parado, login do tribunal recusado ou desligado, Diário sem rodar) → quem administra as
 *     integrações; certificado vencendo → titular e administradores; 8h: processos sem fonte ou sem número (quando aumentam ou 1x por semana);
 *  4. às 8h (hora do escritório) → resumo diário por e-mail;
 *  5. dias úteis: publicação sem destino além do limite sobe a quem administra (8h–18h) e, às 18h, o fechamento do dia.
 * O aviso no celular é genérico (sem cliente nem número), como os de prazo.
 */

/** Janela larga: se a rotina ficar parada, o que ainda não foi avisado sai na volta. */
const NOTICE_WINDOW_MS = 7 * 24 * 3600_000;
const MOVEMENT_MAX_AGE_DAYS = 7;
const DJEN_STALLED_MS = 12 * 3600_000;
/** Monitor de cliente roda 1x por dia: o limite dele é outro. */
const DJEN_CLIENT_STALLED_MS = CLIENT_MONITOR_INTERVAL_MS + 16 * 3600_000;
/** E-mail (e celular) só do que acabou de chegar, com teto por pessoa em cada rodada; o resto fica no sistema. */
const EMAIL_MAX_AGE_MS = 24 * 3600_000;
const EMAIL_MAX_PER_RUN = 20;
/** Sem aumento na contagem, o aviso de processos sem acompanhamento só volta depois destes dias. */
const SOURCES_GAP_REPEAT_DAYS = 7;
/** Falha passageira com nova tentativa marcada só vira aviso a partir desta quantidade de falhas seguidas. */
const ALERT_AFTER_FAILURES = 3;
const STALL_MS = 20 * 60_000;
const DIGEST_HOUR = 8;
const CLOSING_HOUR = 18;
const PROBLEM_STATUSES = ["FAILED", "ERROR", "NEEDS_ACTION"];
/** Bloqueio do firewall mantém o acesso "conectado" (a sessão guardada ainda vale): avisa a partir da 2ª tentativa seguida. */
const FIREWALL_ALERT_AFTER = 2;

const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const localHour = (tz: string, now: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hour12: false }).format(now)) % 24;

type Prefs = { noticeAlerts: boolean; dailyDigest: boolean; emailAlerts: boolean };
const DEFAULT_PREFS: Prefs = { noticeAlerts: true, dailyDigest: true, emailAlerts: true };

export type JudicialAlertsResult = { orgs: number; whatsapp: number; noticeAlerts: number; movementAlerts: number; adminAlerts: number; stalledAlerts: number; closings: number; certificateAlerts: number; coverageAlerts: number; errors: number; digests: number; emails: number; pushes: number; mailDriver: boolean };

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
    orderBy: { createdAt: "asc" }, select: { id: true, caseId: true }, take: 2000,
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
    select: { id: true, title: true, caseId: true, caseNumber: true, court: true, courtCode: true, sourceSystem: true, createdAt: true, case: { select: { title: true, number: true } } },
    orderBy: { createdAt: "asc" },
    take: 5000,
  });
  const movFloor = new Date(now.getTime() - MOVEMENT_MAX_AGE_DAYS * 24 * 3600_000);
  const movements = await db.caseEvent.findMany({
    where: { organizationId: org.id, kind: "COURT_MOVEMENT", createdAt: { gte: since }, occurredAt: { gte: movFloor } },
    orderBy: { occurredAt: "desc" },
    select: { id: true, caseId: true, title: true, createdAt: true, case: { select: { title: true, number: true } } },
    take: 5000,
  });
  const caseIds = [...new Set([...notices.map((n) => n.caseId!), ...movements.map((m) => m.caseId)])];
  if (!caseIds.length) return;
  const resp = await responsiblesOf(org.id, caseIds);
  const prefs = await prefsFor(org.id, [...new Set([...resp.values()].flat().map((r) => r.userId))]);
  const sent = await db.notification.findMany({ where: { organizationId: org.id, kind: { in: ["judicial.notice", "judicial.movement"] }, createdAt: { gte: since } }, select: { kind: true, userId: true, dedupeKey: true, link: true, createdAt: true } });
  const noticed = new Set(sent.map((s) => s.dedupeKey));
  // movimentação: até onde cada pessoa já foi avisada em cada processo (o aviso cita a mais nova que ele cobriu)
  const cited = sent.filter((s) => s.kind === "judicial.movement").map((s) => ({ ...s, movementId: s.dedupeKey?.split(":")[1] ?? "" }));
  const citedAt = new Map((await db.caseEvent.findMany({ where: { organizationId: org.id, id: { in: cited.map((c) => c.movementId).filter((id) => /^[0-9a-f-]{36}$/i.test(id)) } }, select: { id: true, createdAt: true } })).map((e) => [e.id, e.createdAt]));
  const seen = new Map<string, number>();
  for (const c of cited) {
    const key = `${c.link}:${c.userId}`;
    seen.set(key, Math.max(seen.get(key) ?? 0, (citedAt.get(c.movementId) ?? c.createdAt).getTime()));
  }

  const delivered = new Map<string, number>();
  for (const n of notices) {
    const recent = n.createdAt.getTime() >= now.getTime() - EMAIL_MAX_AGE_MS;
    const kind = n.sourceSystem === "pje" || n.sourceSystem === "eproc" ? "Intimação" : "Publicação";
    const proc = n.case?.number ?? n.caseNumber ?? "";
    for (const r of resp.get(n.caseId!) ?? []) {
      const p = prefs.get(r.userId) ?? DEFAULT_PREFS;
      if (!p.noticeAlerts || noticed.has(`judicial-notice:${n.id}:${r.userId}`)) continue;
      const created = await notify({ organizationId: org.id, userId: r.userId, kind: "judicial.notice", title: `${kind} nova: ${n.case?.title ?? proc}`.slice(0, 200), body: [r.orphan ? "Processo sem responsável ativo" : null, proc, n.courtCode ?? n.court, n.title].filter(Boolean).join(" · "), link: `/escritorio/juridico/publicacoes/${n.id}`, dedupeKey: `judicial-notice:${n.id}:${r.userId}` });
      if (!created) continue;
      out.noticeAlerts++;
      const count = delivered.get(r.userId) ?? 0;
      if (!recent || count >= EMAIL_MAX_PER_RUN) continue;
      delivered.set(r.userId, count + 1);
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
    for (const r of resp.get(caseId) ?? []) {
      const p = prefs.get(r.userId) ?? DEFAULT_PREFS;
      if (!p.noticeAlerts) continue;
      const fresh = list.filter((m) => m.createdAt.getTime() > (seen.get(`/processos/${caseId}:${r.userId}`) ?? 0));
      if (!fresh.length) continue;
      const first = fresh[0]!;
      const newest = fresh.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
      const created = await notify({ organizationId: org.id, userId: r.userId, kind: "judicial.movement", title: `${fresh.length > 1 ? `${fresh.length} movimentações novas` : "Movimentação nova"}: ${first.case.title}`.slice(0, 200), body: [first.case.number, first.title].filter(Boolean).join(" · "), link: `/processos/${caseId}`, dedupeKey: `judicial-movement:${newest.id}:${r.userId}` });
      if (!created) continue;
      out.movementAlerts++;
      out.pushes += await pushOnce(org.id, r.userId, `judicial-movement:${newest.id}`, "LegalOS: movimentação nova", "Um processo seu andou no tribunal. Toque para ver.", `/processos/${caseId}`, org.timezone, now);
    }
  }
}

/** Problemas de captura que quem administra precisa resolver. */
export async function captureProblems(organizationId: string, now: Date) {
  const select = { id: true, label: true, status: true, statusMessage: true, statusAt: true, lastLoginAt: true, failureCount: true, nextAttemptAt: true } as const;
  const [stalled, problems, disabled, djen, enabledAccesses] = await Promise.all([
    db.robotJob.findFirst({ where: { organizationId, status: "QUEUED", runAfter: { lt: new Date(now.getTime() - STALL_MS) } }, orderBy: { runAfter: "asc" }, select: { id: true, runAfter: true } }),
    db.portalAccess.findMany({ where: { organizationId, enabled: true, OR: [{ status: { in: PROBLEM_STATUSES } }, { status: "CONNECTED", failureCount: { gte: FIREWALL_ALERT_AFTER }, statusMessage: { contains: "firewall do tribunal" } }] }, select }),
    db.portalAccess.findMany({ where: { organizationId, enabled: false, status: "NEEDS_ACTION" }, select: { ...select, jobs: { orderBy: { createdAt: "desc" }, take: 1, select: { summary: true } } } }),
    db.djenMonitor.findMany({ where: { organizationId, enabled: true }, orderBy: { createdAt: "asc" }, select: { id: true, label: true, clientId: true, lastSuccessAt: true, createdAt: true } }),
    db.portalAccess.count({ where: { organizationId, enabled: true } }),
  ]);
  // desligado pelo robô (conta bloqueada) é diferente de desligado por uma pessoa
  const blocked = disabled.filter((a) => (a.jobs[0]?.summary as { code?: string } | null)?.code === "ACCOUNT_BLOCKED");
  const accesses = problems.filter((a) => !(a.status === "ERROR" && a.nextAttemptAt && a.failureCount < ALERT_AFTER_FAILURES));
  const beat = enabledAccesses && evolutionJudicialLoginEnabled(organizationId) ? await lastRobotHeartbeat() : null;
  const robotDeadSince = beat && now.getTime() - beat.getTime() > ROBOT_DEAD_MS ? beat : null;
  const djenStalled = djen.filter((m) => now.getTime() - (m.lastSuccessAt ?? m.createdAt).getTime() > (m.clientId ? DJEN_CLIENT_STALLED_MS : DJEN_STALLED_MS));
  const notices = await staleEprocNotices(organizationId, now);
  return { stalled, robotDeadSince, accesses, blocked, djen: djenStalled, notices };
}

async function adminAlerts(org: { id: string; timezone: string }, now: Date, out: JudicialAlertsResult) {
  const { stalled, robotDeadSince, accesses, blocked, djen, notices } = await captureProblems(org.id, now);
  if (!stalled && !robotDeadSince && !accesses.length && !blocked.length && !djen.length && !notices.length) return;
  const admins = await integrationAdmins(org.id);
  const prefs = await prefsFor(org.id, admins.map((a) => a.userId));
  const today = todayYmd(org.timezone, now);
  const tribunal = "Enquanto isso, intimações e andamentos deste tribunal podem não chegar ao LegalOS.";
  const items: { key: string; title: string; body: string; effect: string }[] = [];
  if (robotDeadSince) items.push({ key: `robot-dead:${org.id}:${today}`, title: "Robô dos tribunais parado", body: `O robô não dá sinal de vida desde ${formatYmd(todayYmd(org.timezone, robotDeadSince))}. Nenhum tribunal está sendo atualizado. Avise o suporte.`, effect: tribunal });
  else if (stalled) items.push({ key: `robot-stalled:${org.id}:${today}`, title: "Robô dos tribunais parado", body: `Há trabalho na fila desde ${formatYmd(dateToYmd(stalled.runAfter))} sem começar. Nenhum tribunal está sendo atualizado até o serviço do robô voltar.`, effect: tribunal });
  // uma vez por dia (o horário do status muda a cada nova tentativa); volta a avisar se o acesso funcionar e cair de novo
  for (const a of accesses) items.push({ key: `access-problem:${a.id}:${a.lastLoginAt?.toISOString() ?? "never"}:${today}`, title: `Tribunal com problema: ${a.label}`, body: plainRobotMessage(a.statusMessage) || "O login no tribunal precisa de atenção.", effect: tribunal });
  for (const a of blocked) items.push({ key: `access-disabled:${a.id}:${a.statusAt?.toISOString() ?? today}`, title: `Acesso desligado pelo robô: ${a.label}`, body: `${plainRobotMessage(a.statusMessage) || "O tribunal informou bloqueio da conta."} Confira o acesso direto no portal e depois ligue de novo em Fontes e conexões.`, effect: tribunal });
  for (const a of notices) items.push({ key: `eproc-notices:${a.id}:${today}`, title: `Intimações não lidas: ${a.label}`, body: staleNoticesDetail(a.lastNoticesAt, org.timezone), effect: tribunal });
  // um aviso por escritório e por dia, com todos os monitoramentos parados (podem ser centenas)
  if (djen.length) items.push({ key: `djen-stalled:${org.id}:${today}`, title: `Diário sem busca com sucesso em ${djen.length} ${plural(djen.length, "monitoramento", "monitoramentos")}`, body: `Sem busca completa recente: ${djen.slice(0, 5).map((m) => m.label).join(", ")}${djen.length > 5 ? ` e mais ${djen.length - 5}` : ""}.`, effect: "Enquanto isso, publicações podem não chegar ao LegalOS. Confira também direto no Diário." });
  for (const it of items) {
    for (const a of admins) {
      const created = await notify({ organizationId: org.id, userId: a.userId, kind: "judicial.capture_problem", title: it.title, body: it.body, link: "/escritorio/juridico/fontes", dedupeKey: `${it.key}:${a.userId}` });
      if (!created) continue;
      out.adminAlerts++;
      if ((prefs.get(a.userId) ?? DEFAULT_PREFS).emailAlerts) out.emails += await mail(org.id, a.email, `${it.key}:${a.userId}`, it.title, { title: it.title, paragraphs: [it.body, it.effect], button: { label: "Abrir Fontes e conexões", url: `${appUrl()}/escritorio/juridico/fontes` } });
    }
  }
}

/** Certificado vencendo (30 e 7 dias) ou vencido: titular e administradores, no sistema e por e-mail. */
async function certificateAlerts(org: { id: string; timezone: string }, now: Date, out: JudicialAlertsResult) {
  out.certificateAlerts += await runCertificateExpiryCheck(org.id, now, async (w) => {
    const [user, prefs] = await Promise.all([db.user.findFirst({ where: { id: w.userId, disabledAt: null }, select: { email: true } }), prefsFor(org.id, [w.userId])]);
    if (!(prefs.get(w.userId) ?? DEFAULT_PREFS).emailAlerts) return;
    out.emails += await mail(org.id, user?.email, `${w.dedupeKey}:${w.userId}`, w.title, { title: w.title, paragraphs: [w.body], button: { label: "Abrir Fontes e conexões", url: `${appUrl()}/escritorio/juridico/fontes?aba=acessos` } });
  });
}

/**
 * Às 8h: processos que nada acompanha e processos judiciais sem número válido. Só avisa de novo quando a contagem
 * aumenta ou uma semana depois; escritório que não configurou nenhuma fonte fica de fora.
 */
async function coverageAlerts(org: { id: string; timezone: string }, now: Date, out: JudicialAlertsResult) {
  if (localHour(org.timezone, now) !== DIGEST_HOUR) return;
  const [accesses, monitors] = await Promise.all([
    db.portalAccess.count({ where: { organizationId: org.id, enabled: true } }),
    db.djenMonitor.count({ where: { organizationId: org.id, enabled: true } }),
  ]);
  if (!accesses && !monitors) return;
  const today = todayYmd(org.timezone, now);
  const admins = await db.membership.findMany({
    where: { organizationId: org.id, status: "ACTIVE", user: { disabledAt: null }, role: { permissions: { has: "integrations:manage" } } },
    select: { userId: true, user: { select: { email: true } }, role: { select: { permissions: true } } },
  });
  const prefs = await prefsFor(org.id, admins.map((a) => a.userId));
  for (const a of admins) {
    // chave: sources-gap:escritório:dia:contagem:pessoa
    const last = await db.notification.findFirst({ where: { organizationId: org.id, userId: a.userId, kind: "judicial.sources_gap" }, orderBy: { createdAt: "desc" }, select: { dedupeKey: true } });
    const [, , lastDay, lastTotal] = last?.dedupeKey?.split(":") ?? [];
    if (lastDay === today) continue;
    // a contagem respeita o que cada pessoa pode ver (sigilosos)
    const c = await coverageOverview({ organizationId: org.id, userId: a.userId, timezone: org.timezone, permissions: new Set(a.role.permissions) } as unknown as TenantContext, now);
    const total = c.uncoveredTotal + c.withoutNumberTotal;
    if (!total || (lastDay && total <= Number(lastTotal) && diffDays(today, lastDay) < SOURCES_GAP_REPEAT_DAYS)) continue;
    const parts = [
      ...(c.uncoveredTotal ? [`${c.uncoveredTotal} ${plural(c.uncoveredTotal, "processo", "processos")} sem nenhuma fonte`] : []),
      ...(c.withoutNumberTotal ? [`${c.withoutNumberTotal} ${plural(c.withoutNumberTotal, "processo", "processos")} sem número válido`] : []),
    ];
    const key = `sources-gap:${org.id}:${today}:${total}:${a.userId}`;
    const title = `Sem acompanhamento: ${parts.join(" e ")}`;
    const body = "Abra Fontes e conexões para ver quais são e corrigir.";
    const created = await notify({ organizationId: org.id, userId: a.userId, kind: "judicial.sources_gap", title, body, link: "/escritorio/juridico/fontes", dedupeKey: key });
    if (!created) continue;
    out.coverageAlerts++;
    if ((prefs.get(a.userId) ?? DEFAULT_PREFS).emailAlerts) out.emails += await mail(org.id, a.user.email, key, title, { title, paragraphs: [body], button: { label: "Abrir Fontes e conexões", url: `${appUrl()}/escritorio/juridico/fontes` } });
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
      button: { label: "Abrir Publicações", url: `${appUrl()}${link}` },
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
  if (problems && (problems.stalled || problems.robotDeadSince || problems.accesses.length || problems.blocked.length || problems.djen.length || problems.notices.length)) {
    lines.push("Captura dos tribunais com problema:");
    if (problems.robotDeadSince) lines.push("• O robô dos tribunais está parado (sem sinal de vida).");
    else if (problems.stalled) lines.push("• O robô dos tribunais está parado (trabalho na fila sem começar).");
    for (const a of problems.notices) lines.push(`• ${a.label}: citações/intimações não estão sendo lidas; confira no eproc.`);
    for (const a of problems.blocked) lines.push(`• ${a.label}: desligado pelo robô (conta bloqueada no tribunal).`);
    if (problems.djen.length) lines.push(`• Diário: ${problems.djen.length} ${plural(problems.djen.length, "monitoramento", "monitoramentos")} sem busca com sucesso recente.`);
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
      button: { label: "Abrir Publicações", url: `${appUrl()}/escritorio/juridico/publicacoes` },
      footer: "LegalOS — resumo diário automático. Para não receber, desligue em Minha conta › Avisos.",
    });
    out.digests += sent;
    out.emails += sent;
  }
}

export async function runJudicialAlerts(now: Date = new Date()): Promise<JudicialAlertsResult> {
  const { getMailer } = await import("@/lib/mail/mailer");
  const out: JudicialAlertsResult = { orgs: 0, whatsapp: 0, noticeAlerts: 0, movementAlerts: 0, adminAlerts: 0, stalledAlerts: 0, closings: 0, certificateAlerts: 0, coverageAlerts: 0, errors: 0, digests: 0, emails: 0, pushes: 0, mailDriver: getMailer().delivers };
  const orgs = await db.organization.findMany({ where: { deletedAt: null, suspendedAt: null }, select: { id: true, timezone: true } });
  const failedSteps = new Set<string>();
  for (const org of orgs) {
    out.orgs++;
    for (const step of [noticeAndMovementAlerts, whatsappAsks, adminAlerts, certificateAlerts, coverageAlerts, followupAlerts, digests]) {
      try {
        await step(org, now, out);
      } catch (e) {
        out.errors++;
        failedSteps.add(step.name);
        logger.warn("judicial_alerts.step_failed", { organizationId: org.id, step: step.name, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  // todos os passos rodam; no fim, a rotina é registrada como falha (e o dono é avisado)
  if (out.errors) throw new Error(`Avisos judiciais: ${out.errors} passo(s) falharam (${[...failedSteps].join(", ")}).`);
  return out;
}

