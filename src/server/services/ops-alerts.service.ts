import { lastCustomerPath } from "./platform-wave11.service";
/**
 * Aviso ao dono da plataforma: rotina que não rodou/atrasou/falhou, baixa de pagamento com erro ou item preso.
 * Um e-mail quando o problema abre e outro quando normaliza (nada a cada rodada). O texto leva só nomes de rotinas,
 * contagens e horários: nunca dados de escritórios ou clientes, nem a mensagem do erro.
 * E-mail direto (não pela fila): a própria fila pode ser o que está parado.
 */
import { reopenReturnedErrors } from "./platform-errors.service";
import { formatDateTime } from "@/lib/dates/format";
import { db } from "@/lib/db/client";
import { hasDiskRoom } from "@/lib/storage/disk-guard";
import { getMailer, sendMailSafe } from "@/lib/mail/mailer";
import { sendToSub, setup, type PushPayload } from "./push.service";
import { CLIENT_MONITOR_INTERVAL_MS } from "@/lib/djen/client";
import { evolutionJudicialLoginEnabled } from "@/lib/evolution-judicial-login";
import { JOBS, lastRobotHeartbeat, lateAfterMs, ROBOT_DEAD_MS, type JobKey } from "@/server/job-runs";

/** Rotinas que o agendador do servidor chama (scripts/server/install-cron.sh). As demais não são cobradas. */
export const SCHEDULED_JOBS: JobKey[] = ["webhooks", "mail", "drive", "billing", "whatsapp-billing", "document-reminders", "pix-itau", "itau-statement", "chat-sla", "chat-extras", "push-due", "judicial-alerts", "djen", "datajud", "bpo", "audience", "assinaai", "assinatura-propria", "daily-manager", "audit-chain", "admin-digest"];
/** Nestas, `errors > 0` no resultado significa pagamento ou extrato que não pôde ser conferido. */
const SETTLEMENT_JOBS: JobKey[] = ["pix-itau", "itau-statement"];

const MIN = 60_000;
/** Só dá por normalizado depois deste tempo sem o problema (falha intermitente não gera e-mail a cada vez). */
const QUIET_MS = 15 * MIN;
const HUNG_MS = 15 * MIN;
/** O Diário roda a cada 30 min: meio dia sem nenhuma busca inteira é problema. */
const DJEN_STALLED_MS = 12 * 60 * MIN;
/** Monitor de cliente roda 1x por dia: o limite dele é outro. */
const DJEN_CLIENT_STALLED_MS = CLIENT_MONITOR_INTERVAL_MS + 16 * 60 * MIN;

export type OpsProblem = { key: string; label: string };

export async function detectProblems(now = new Date()): Promise<OpsProblem[]> {
  const t = now.getTime();
  const before = (ms: number) => new Date(t - ms);
  const out: OpsProblem[] = [];
  // "nunca rodou" só conta depois que o próprio vigia está no ar há tempo suficiente (instalação nova não dispara tudo)
  const first = await db.jobRun.findFirst({ where: { job: "ops-alerts" }, orderBy: { startedAt: "asc" }, select: { startedAt: true } });
  const watchingFor = first ? t - first.startedAt.getTime() : 0;

  // DataJud: o que vale são as rodadas que de fato consultaram algo (uma rodada vazia "OK" não apaga a falha anterior)
  const datajud = (await db.jobRun.findMany({ where: { job: "datajud", status: { in: ["OK", "ERROR"] }, startedAt: { lte: now } }, orderBy: { startedAt: "desc" }, take: 500, select: { status: true, summary: true } }))
    .map((r) => {
      const s = (r.summary ?? {}) as { ok?: number; partial?: number; failed?: number };
      return { status: r.status, summary: r.summary, attempted: (s.ok ?? 0) + (s.partial ?? 0) + (s.failed ?? 0), failed: s.failed ?? 0 };
    })
    .filter((r) => r.status === "ERROR" || r.attempted > 0);

  for (const job of SCHEDULED_JOBS) {
    const [last, done] = await Promise.all([
      db.jobRun.findFirst({ where: { job }, orderBy: { startedAt: "desc" }, select: { status: true, startedAt: true } }),
      db.jobRun.findFirst({ where: { job, status: { not: "RUNNING" } }, orderBy: { startedAt: "desc" }, select: { status: true, summary: true } }),
    ]);
    const { label, everyMin } = JOBS[job];
    const late = lateAfterMs(everyMin);
    let what: string | null = null;
    if (!last) what = watchingFor > late ? "não rodou" : null;
    else if (last.status === "RUNNING" && t - last.startedAt.getTime() > HUNG_MS) what = "começou e não terminou";
    else if (last.status !== "RUNNING" && t - last.startedAt.getTime() > late) what = "atrasada";
    else if ((job === "datajud" ? datajud[0] : done)?.status === "ERROR") what = "falhou";
    else if (SETTLEMENT_JOBS.includes(job) && Number((done?.summary as { errors?: number } | null)?.errors ?? 0) > 0) what = "terminou com falha em baixa/conferência";
    if (what) out.push({ key: `rotina:${job}`, label: `${label}: ${what}` });
  }

  const [asaas, itau, mailFailed, mailLate, hooksLate, pixStuck, driveFailed] = await Promise.all([
    db.appError.count({ where: { source: "baixa:asaas", createdAt: { gte: before(60 * MIN) } } }),
    db.appError.count({ where: { source: "baixa:pix-itau", createdAt: { gte: before(60 * MIN) } } }),
    db.mailOutbox.count({ where: { status: "FAILED", createdAt: { gte: before(7 * 86_400_000) } } }),
    db.mailOutbox.count({ where: { status: "PENDING", nextAttemptAt: { lt: before(60 * MIN) } } }),
    db.webhookDelivery.count({ where: { status: "PENDING", nextAttemptAt: { lt: before(60 * MIN) } } }),
    db.feePixCharge.count({ where: { status: "CREATING", createdAt: { lt: before(30 * MIN) } } }),
    db.documentDriveSync.count({ where: { status: "FAILED" } }),
  ]);
  const items: [string, number, string][] = [
    ["baixa:asaas", asaas, "Baixa automática pelo Asaas: falha ao processar aviso de pagamento"],
    ["baixa:pix-itau", itau, "Baixa automática pelo Pix Itaú: falha ao processar aviso de pagamento"],
    ["preso:email-falhou", mailFailed, "E-mails que desistiram de ser enviados"],
    ["preso:email-fila", mailLate, "E-mails parados na fila há mais de 1 hora"],
    ["preso:webhooks", hooksLate, "Webhooks parados na fila há mais de 1 hora"],
    ["preso:cobranca-pix", pixStuck, "Cobranças Pix/boleto presas na criação"],
    ["preso:drive", driveFailed, "Documentos que não foram para o Google Drive"],
  ];
  for (const [key, n, label] of items) if (n > 0) out.push({ key, label: `${label} (${n})` });

  const entry = await lastCustomerPath();
  const down = entry && t - Date.parse(entry.at) < 60 * MIN ? entry.results.filter((r) => !r.ok) : [];
  if (down.length) out.push({ key: "caminho:fora", label: `Caminho do cliente com falha: ${down.map((r) => r.path).join(", ")}` });

  if (!(await hasDiskRoom())) out.push({ key: "disco:cheio", label: "Servidor com pouco espaço em disco: captura de anexos dos tribunais pausada" });

  // robô morto (só onde o login judicial está ligado)
  if (evolutionJudicialLoginEnabled()) {
    const beat = await lastRobotHeartbeat();
    if (beat ? t - beat.getTime() > ROBOT_DEAD_MS : watchingFor > ROBOT_DEAD_MS) out.push({ key: "robo:parado", label: "Robô dos tribunais: sem sinal de vida" });
  }
  const stalledSince = (ms: number) => [{ lastSuccessAt: { lt: before(ms) } }, { lastSuccessAt: null, createdAt: { lt: before(ms) } }];
  const djenStalled = await db.djenMonitor.count({
    where: { enabled: true, organization: { deletedAt: null, suspendedAt: null }, OR: [{ clientId: null, OR: stalledSince(DJEN_STALLED_MS) }, { clientId: { not: null }, OR: stalledSince(DJEN_CLIENT_STALLED_MS) }] },
  });
  if (djenStalled) out.push({ key: "djen:sem-sucesso", label: `Monitoramentos do DJEN sem busca com sucesso recente (${djenStalled})` });
  // consultas falhando dentro de rodadas "OK" (rodada ERROR já sai como "falhou" acima)
  if (datajud[0]?.status === "OK") {
    let attempted = 0, failed = 0;
    for (const r of datajud) {
      if (r.status !== "OK") continue;
      attempted += r.attempted;
      failed += r.failed;
      if (attempted >= 10) break;
    }
    if (attempted >= 3 && failed * 2 > attempted) out.push({ key: "datajud:falhando", label: "DataJud: a maioria das consultas está falhando" });
  }
  return out;
}

async function recipients(): Promise<string[]> {
  const rows = await db.platformAdmin.findMany({ where: { user: { disabledAt: null } }, select: { user: { select: { email: true } } } });
  return rows.map((r) => r.user.email);
}

/** Só chega a quem administra a plataforma e ligou as notificações neste aparelho. */
export async function pushToAdmins(payload: PushPayload): Promise<number> {
  if (!setup()) return 0;
  const admins = await db.platformAdmin.findMany({ where: { user: { disabledAt: null } }, select: { userId: true } });
  const subs = await db.pushSubscription.findMany({ where: { userId: { in: admins.map((a) => a.userId) } } });
  let sent = 0;
  for (const sub of subs) if ((await sendToSub(sub, payload)) === "ok") sent++;
  return sent;
}

async function sendToAdmins(subject: string, intro: string, lines: string[]): Promise<boolean> {
  const base = process.env.APP_URL?.replace(/\/+$/, "") ?? "";
  const text = [intro, "", ...lines.map((l) => `- ${l}`), "", `Detalhes: ${base}/admin/developer`, "", "E-mail automático, não responda."].join("\n");
  await pushToAdmins({ title: subject, body: lines.slice(0, 3).join(" · ").slice(0, 160), url: "/admin/saude", tag: "platform-ops" });
  let delivered = false;
  for (const to of await recipients()) delivered = (await sendMailSafe({ to, subject, text })).delivered || delivered;
  return delivered;
}

export type OpsAlertsResult = { open: number; alerted: number; recovered: number; skipped: boolean };

export async function runOpsAlerts(now = new Date()): Promise<OpsAlertsResult> {
  await reopenReturnedErrors(); // erro dado como resolvido que voltou
  const problems = await detectProblems(now);
  for (const p of problems) await db.opsAlert.upsert({ where: { key: p.key }, create: { ...p, openedAt: now, lastSeenAt: now }, update: { label: p.label, lastSeenAt: now } });

  const keys = problems.map((p) => p.key);
  const gone = await db.opsAlert.findMany({ where: { key: { notIn: keys }, lastSeenAt: { lte: new Date(now.getTime() - QUIET_MS) } } });
  // quem nunca foi avisado some em silêncio
  await db.opsAlert.deleteMany({ where: { key: { in: gone.filter((g) => !g.notifiedAt).map((g) => g.key) }, notifiedAt: null } });

  const result: OpsAlertsResult = { open: problems.length, alerted: 0, recovered: 0, skipped: !getMailer().delivers };
  // pausa para manutenção: o problema fica na tela, mas nenhum e-mail sai nem é marcado como enviado
  const pause = await db.platformMetricsSettings.findUnique({ where: { id: "default" }, select: { maintenanceUntil: true } });
  if (pause?.maintenanceUntil && pause.maintenanceUntil > now) result.skipped = true;
  if (result.skipped) return result; // sem e-mail de verdade nada é marcado como avisado; a tela mostra os avisos

  // cada linha é "reservada" antes do envio (duas rodadas simultâneas não mandam o mesmo e-mail); se não sair, volta
  const opened: { key: string; label: string; openedAt: Date }[] = [];
  for (const a of await db.opsAlert.findMany({ where: { key: { in: keys }, notifiedAt: null }, orderBy: { key: "asc" } })) {
    if ((await db.opsAlert.updateMany({ where: { key: a.key, notifiedAt: null }, data: { notifiedAt: now } })).count) opened.push(a);
  }
  if (opened.length) {
    const ok = await sendToAdmins(`[LegalOS] Atenção: ${opened.length === 1 ? "1 problema" : `${opened.length} problemas`} no sistema`, "O LegalOS encontrou:", opened.map((a) => `${a.label} (desde ${formatDateTime(a.openedAt)})`));
    if (ok) result.alerted = opened.length;
    else await db.opsAlert.updateMany({ where: { key: { in: opened.map((a) => a.key) } }, data: { notifiedAt: null } });
  }

  // ninguém marcou “estou vendo” em uma hora: avisa mais uma vez, só uma
  const ignored = await db.opsAlert.findMany({ where: { key: { in: keys }, ackedAt: null, escalatedAt: null, notifiedAt: { lte: new Date(now.getTime() - 3_600_000) } }, orderBy: { key: "asc" } });
  if (ignored.length && (await sendToAdmins(`[LegalOS] Ainda sem resposta: ${ignored.length === 1 ? "1 problema" : `${ignored.length} problemas`}`, "Ninguém marcou “estou vendo” em Saúde e integrações:", ignored.map((a) => `${a.label} (desde ${formatDateTime(a.openedAt)})`)))) {
    await db.opsAlert.updateMany({ where: { key: { in: ignored.map((a) => a.key) } }, data: { escalatedAt: now } });
  }

  const back: typeof gone = [];
  for (const g of gone.filter((x) => x.notifiedAt)) {
    if ((await db.opsAlert.deleteMany({ where: { key: g.key, lastSeenAt: g.lastSeenAt } })).count) back.push(g);
  }
  if (back.length) {
    // o rótulo guardado descreve a falha; no aviso de normalização vai só o nome (sem a situação e a contagem)
    const ok = await sendToAdmins("[LegalOS] Normalizado", "Voltou ao normal:", back.map((g) => g.label.replace(/(: [^:]*| \(\d+\))$/, "")));
    if (ok) result.recovered = back.length;
    else await db.opsAlert.createMany({ data: back, skipDuplicates: true });
  }
  return result;
}
