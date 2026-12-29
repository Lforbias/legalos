import { db } from "@/lib/db/client";
import { addDays, dateToYmd, diffDays, formatYmd, todayYmd, weekday, ymdToDate } from "@/lib/dates/ymd";
import { assertCan, can, type TenantContext } from "@/server/context";
import { caseVisibility } from "./case.service";
import { conversationVisibility, conversationVisibilitySql } from "./chat-visibility";

/**
 * Visão geral do gestor (modo gerencial): quem está esperando, riscos e promessas sem retorno.
 * Cálculo em código sobre o que já está gravado. Não usa IA, não grava nada e não envia mensagem.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Janela das mensagens olhadas para reclamação e promessa. */
const LOOKBACK_DAYS = 14;
const NPS_DAYS = 30;
const DEADLINE_DAYS = 5;
const CLOSED = ["RESOLVED", "CLOSED"];

export const WAIT_BANDS = [
  { key: "1h", label: "Até 1 hora", max: HOUR },
  { key: "4h", label: "1 a 4 horas", max: 4 * HOUR },
  { key: "24h", label: "4 a 24 horas", max: DAY },
  { key: "3d", label: "1 a 3 dias", max: 3 * DAY },
  { key: "more", label: "Mais de 3 dias", max: Infinity },
] as const;
export type BandKey = (typeof WAIT_BANDS)[number]["key"];
export const bandOf = (ms: number): BandKey => WAIT_BANDS.find((b) => ms <= b.max)!.key;

const COMPLAINT = /\breclama(r|cao|coes|ndo)?\b|\babsurd[oa]\b|\bdescaso\b|ninguem (me )?responde|\boab\b|\bprocon\b|outro advogado|outra advogada|cancelar (o |meu )?contrato|\bgolpe\b/;
const PROMISE = /\bvou (verificar|ver|conferir|confirmar|consultar|analisar|checar)\b|\bja (te |lhe )?retorno\b|\b(te|lhe) (aviso|envio|mando|retorno)\b|\b(retorno|retornaremos|avisaremos|enviaremos) (amanha|assim que|em breve)|\b(amanha|ate (segunda|terca|quarta|quinta|sexta))\b.{0,40}\b(envio|mando|retorno|aviso)|\b(envio|mando|retorno|aviso)\b.{0,40}\b(amanha|ate (segunda|terca|quarta|quinta|sexta))\b/;

const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
export const isComplaint = (text: string) => COMPLAINT.test(plain(text));
export const isPromise = (text: string) => PROMISE.test(plain(text));

/** Trecho da mensagem em volta do que foi reconhecido. */
function excerpt(text: string, re: RegExp): string {
  const flat = text.normalize("NFC").replace(/\s+/g, " ").trim();
  const at = re.exec(plain(flat))?.index ?? 0;
  const from = Math.max(0, at - 60);
  return `${from ? "…" : ""}${flat.slice(from, from + 160)}${from + 160 < flat.length ? "…" : ""}`;
}

/** Um dia útil depois (fim de semana não conta; feriado ainda não entra na conta). */
export function businessDayLater(sent: Date, timeZone: string): Date {
  let due = new Date(sent.getTime() + DAY);
  while ([0, 6].includes(weekday(todayYmd(timeZone, due)))) due = new Date(due.getTime() + DAY);
  return due;
}

export type RiskKind = "deadline" | "complaint" | "nps" | "silent";
export type Risk = { key: string; kind: RiskKind; conversationId: string; name: string; reason: string; excerpt: string | null; possible: boolean };

const nameOf = (c: { waId: string; contactName: string | null; client: { name: string } | null }) => c.client?.name ?? c.contactName ?? c.waId;

export async function managerOverview(ctx: TenantContext, now = new Date()) {
  assertCan(ctx, "whatsapp:manage");
  const org = ctx.organizationId;
  const visible = conversationVisibility(ctx);
  const open = { organizationId: org, status: "OPEN", serviceStatus: { notIn: CLOSED }, NOT: { waId: { contains: "@g.us" } } };

  // Uma linha por conversa aberta: desde quando espera (primeira mensagem sem resposta de uma pessoa) e quem falou por último.
  const rows = await db.$queryRaw<{ id: string; waId: string; contactName: string | null; clientName: string | null; assignee: string | null; bot: boolean; since: Date | null; lastDirection: string | null; lastAutomatic: boolean | null; lastAt: Date | null }[]>`
    SELECT c.id, c.wa_id AS "waId", c.contact_name AS "contactName", cl.name AS "clientName", u.name AS assignee,
      (c.assigned_to_id IS NULL AND b.state IS NOT NULL AND b.state <> 'DONE') AS bot,
      w.since, l.direction AS "lastDirection", l.automatic AS "lastAutomatic", l.created_at AS "lastAt"
    FROM whatsapp_conversations c
    LEFT JOIN clients cl ON cl.id = c.client_id
    LEFT JOIN users u ON u.id = c.assigned_to_id
    LEFT JOIN whatsapp_bot_sessions b ON b.conversation_id = c.id
    LEFT JOIN LATERAL (
      SELECT min(m.created_at) AS since FROM whatsapp_messages m
      WHERE m.conversation_id = c.id AND m.direction = 'IN' AND m.deleted_at IS NULL
        AND m.created_at > COALESCE((SELECT max(o.created_at) FROM whatsapp_messages o
          WHERE o.conversation_id = c.id AND o.direction = 'OUT' AND NOT o.automatic AND o.deleted_at IS NULL AND o.status <> 'FAILED'), '-infinity')
    ) w ON true
    LEFT JOIN LATERAL (
      SELECT m.direction, m.automatic, m.created_at FROM whatsapp_messages m
      WHERE m.conversation_id = c.id AND m.direction IN ('IN', 'OUT') AND m.deleted_at IS NULL AND m.status <> 'FAILED'
      ORDER BY m.created_at DESC LIMIT 1
    ) l ON true
    WHERE c.organization_id = ${org}::uuid AND c.status = 'OPEN' AND c.service_status NOT IN ('RESOLVED', 'CLOSED') AND c.wa_id NOT LIKE '%@g.us%'
      AND NOT EXISTS (SELECT 1 FROM chat_contact_controls x WHERE x.organization_id = c.organization_id AND x.account_id = c.account_id AND x.wa_id = c.wa_id AND x.blocked)
      ${conversationVisibilitySql(ctx)}`;
  const nameRow = (r: (typeof rows)[number]) => r.clientName ?? r.contactName ?? r.waId;

  const waiting = rows
    .filter((r) => r.since && !r.bot)
    .map((r) => ({ conversationId: r.id, name: nameRow(r), assignee: r.assignee, since: r.since!, band: bandOf(now.getTime() - r.since!.getTime()) }))
    .sort((a, b) => a.since.getTime() - b.since.getTime());

  const risks: Risk[] = [];

  // 1. Prazo, audiência ou perícia chegando, com o cliente sem resposta.
  const today = todayYmd(ctx.timezone, now);
  const showsDates = can(ctx, "deadlines:read") && can(ctx, "cases:read");
  if (showsDates && waiting.length) {
    const convs = await db.whatsappConversation.findMany({
      where: { AND: [{ organizationId: org, id: { in: waiting.map((w) => w.conversationId) } }, visible] },
      select: { id: true, clientId: true, caseId: true, caseLinks: { select: { caseId: true } } },
    });
    const limit = addDays(today, DEADLINE_DAYS);
    const caseSelect = { select: { parties: { where: { isOurClient: true }, select: { clientId: true } } } };
    const caseWhere = { AND: [{ organizationId: org, deletedAt: null }, caseVisibility(ctx)] };
    const [deadlines, events] = await Promise.all([
      db.deadline.findMany({
        where: { organizationId: org, status: { in: ["DRAFT", "VALIDATED"] }, dueDate: { gte: ymdToDate(today), lte: ymdToDate(limit) }, case: caseWhere },
        select: { title: true, dueDate: true, caseId: true, case: caseSelect },
      }),
      db.agendaEvent.findMany({
        where: {
          organizationId: org, deletedAt: null, status: { notIn: ["DONE", "CANCELED"] },
          startsAt: { gte: new Date(ymdToDate(today).getTime() - DAY), lt: new Date(ymdToDate(limit).getTime() + 2 * DAY) },
          AND: [
            { OR: [{ kind: "HEARING" }, ...["perícia", "pericia", "audiência", "audiencia", "prazo"].map((t) => ({ title: { contains: t, mode: "insensitive" as const } }))] },
            { OR: [{ caseId: null }, { case: caseWhere }] },
          ],
        },
        select: { title: true, startsAt: true, allDay: true, caseId: true, clientId: true, case: caseSelect },
      }),
    ]);
    const dates = [
      ...deadlines.map((d) => ({ date: dateToYmd(d.dueDate), label: `Prazo: ${d.title}`, caseId: d.caseId as string | null, clients: d.case.parties.map((p) => p.clientId) })),
      ...events.map((e) => ({ date: e.allDay ? dateToYmd(e.startsAt) : todayYmd(ctx.timezone, e.startsAt), label: e.title, caseId: e.caseId, clients: e.caseId ? (e.case?.parties.map((p) => p.clientId) ?? []) : [e.clientId] })),
    ].filter((d) => d.date >= today && d.date <= limit).sort((a, b) => a.date.localeCompare(b.date));
    for (const w of waiting) {
      const c = convs.find((x) => x.id === w.conversationId);
      if (!c) continue;
      const cases = new Set([c.caseId, ...c.caseLinks.map((l) => l.caseId)]);
      const hit = dates.find((d) => (d.caseId && cases.has(d.caseId)) || (c.clientId && d.clients.includes(c.clientId)));
      if (!hit) continue;
      const n = diffDays(hit.date, today);
      risks.push({ key: `deadline:${c.id}`, kind: "deadline", conversationId: c.id, name: w.name, possible: false, excerpt: null, reason: `${hit.label} ${n === 0 ? "é hoje" : n === 1 ? "é amanhã" : `em ${n} dias`} (${formatYmd(hit.date)}) e o cliente está sem resposta.` });
    }
  }

  // 2. Palavras de reclamação nas mensagens recentes do cliente.
  const ids = rows.map((r) => r.id);
  const recent = new Date(now.getTime() - LOOKBACK_DAYS * DAY);
  const inbound = ids.length
    ? await db.whatsappMessage.findMany({ where: { organizationId: org, conversationId: { in: ids }, direction: "IN", deletedAt: null, createdAt: { gte: recent } }, orderBy: { createdAt: "desc" }, select: { id: true, conversationId: true, body: true, editedBody: true } })
    : [];
  const heard = inbound.length
    ? new Map((await db.whatsappTranscript.findMany({ where: { organizationId: org, messageId: { in: inbound.filter((m) => !m.body).map((m) => m.id) } }, select: { messageId: true, text: true } })).map((t) => [t.messageId, t.text]))
    : new Map<string, string>();
  const complained = new Set<string>();
  for (const m of inbound) {
    const text = m.editedBody || m.body || heard.get(m.id) || "";
    if (complained.has(m.conversationId) || !isComplaint(text)) continue;
    complained.add(m.conversationId);
    const r = rows.find((x) => x.id === m.conversationId)!;
    risks.push({ key: `complaint:${r.id}`, kind: "complaint", conversationId: r.id, name: nameRow(r), possible: true, excerpt: excerpt(text, COMPLAINT), reason: "Possível reclamação nas mensagens do cliente." });
  }

  // 3. Nota baixa na pesquisa de satisfação (vale mesmo com a conversa já resolvida).
  const surveys = await db.whatsappSurvey.findMany({
    where: { organizationId: org, score: { lte: 6 }, answeredAt: { gte: new Date(now.getTime() - NPS_DAYS * DAY) }, conversation: visible },
    orderBy: { answeredAt: "desc" },
    select: { id: true, score: true, comment: true, conversationId: true, conversation: { select: { waId: true, contactName: true, client: { select: { name: true } } } } },
  });
  for (const s of surveys) risks.push({ key: `nps:${s.id}`, kind: "nps", conversationId: s.conversationId, name: nameOf(s.conversation), possible: false, excerpt: s.comment, reason: `Deu nota ${s.score} na pesquisa de satisfação.` });

  // 4. O escritório falou por último e o cliente sumiu.
  const settings = await db.dailyManagerSettings.findUnique({ where: { organizationId: org }, select: { chaseAfterDays: true } });
  const chaseDays = settings?.chaseAfterDays ?? 15;
  if (chaseDays > 0) {
    for (const r of rows) {
      if (r.lastDirection !== "OUT" || r.lastAutomatic || !r.lastAt) continue;
      const days = Math.floor((now.getTime() - r.lastAt.getTime()) / DAY);
      if (days >= chaseDays) risks.push({ key: `silent:${r.id}`, kind: "silent", conversationId: r.id, name: nameRow(r), possible: false, excerpt: null, reason: `Cliente sem responder há ${days} dias.` });
    }
  }

  // Promessas: a última mensagem de uma pessoa da equipe promete retorno e nada veio depois.
  const said = await db.whatsappMessage.findMany({
    where: { organizationId: org, direction: "OUT", automatic: false, deletedAt: null, status: { not: "FAILED" }, createdAt: { gte: recent }, conversation: { AND: [open, visible] } },
    orderBy: [{ conversationId: "asc" }, { createdAt: "desc" }],
    distinct: ["conversationId"],
    select: { id: true, conversationId: true, body: true, editedBody: true, createdAt: true, author: { select: { name: true } }, conversation: { select: { waId: true, contactName: true, client: { select: { name: true } } } } },
  });
  const spoken = said.length
    ? new Map((await db.whatsappTranscript.findMany({ where: { organizationId: org, messageId: { in: said.filter((m) => !m.body).map((m) => m.id) } }, select: { messageId: true, text: true } })).map((t) => [t.messageId, t.text]))
    : new Map<string, string>();
  const promises = said.flatMap((m) => {
    const text = m.editedBody || m.body || spoken.get(m.id) || "";
    if (!isPromise(text) || businessDayLater(m.createdAt, ctx.timezone) > now) return [];
    return [{ conversationId: m.conversationId, name: nameOf(m.conversation), author: m.author?.name ?? null, at: m.createdAt, days: diffDays(today, todayYmd(ctx.timezone, m.createdAt)), excerpt: excerpt(text, PROMISE) }];
  }).sort((a, b) => a.at.getTime() - b.at.getTime());

  const followUps = (await db.whatsappFollowUp.findMany({
    where: { organizationId: org, doneAt: null, dueAt: { lt: now }, conversation: visible },
    orderBy: { dueAt: "asc" },
    select: { id: true, conversationId: true, dueAt: true, note: true, conversation: { select: { waId: true, contactName: true, client: { select: { name: true } } } } },
  })).map((f) => ({ id: f.id, conversationId: f.conversationId, name: nameOf(f.conversation), dueAt: f.dueAt, note: f.note }));

  return {
    waiting,
    bands: WAIT_BANDS.map((b) => ({ key: b.key, label: b.label, items: waiting.filter((w) => w.band === b.key) })),
    unassigned: waiting.filter((w) => !w.assignee).length,
    showsDates,
    risks,
    promises,
    followUps,
  };
}
