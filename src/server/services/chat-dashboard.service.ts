import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { assertCan, type TenantContext } from "@/server/context";

/**
 * Painel do Chat: retrato da operação de atendimento (estilo "painel de controle").
 * - Chats não resolvidos por atendente/fila, situação atual de todas as conversas e usuários conectados: estado de agora.
 * - Séries diárias (últimos `days` dias, hoje incluso) e mapas dia × hora (últimos 30 dias): no fuso do escritório.
 * - "Atendimento iniciado" = mensagem recebida que abre a conversa ou chega depois do intervalo de reabertura do número.
 * - Tempos em cada situação vêm de `whatsapp_service_status_events` (gravado por trigger; só existe a partir da migração).
 */

const ONLINE_WINDOW_MS = 10 * 60 * 1000; // a sessão é tocada a cada 5 min enquanto a pessoa usa o sistema
const WEEKDAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

export type UnresolvedRow = {
  key: string;
  kind: "NONE" | "QUEUE" | "USER";
  name: string;
  email: string | null;
  online: boolean;
  open: number;
  inService: number;
  waiting: number;
  total: number;
};
export type DaySeries = { day: string; label: string; newChats: number; attendances: number; sent: number; received: number; cumulative: number };
export type TimeSeries = { day: string; label: string; open: number | null; inService: number | null; waiting: number | null; resolve: number | null };
export type ChatDashboard = Awaited<ReturnType<typeof chatDashboard>>;

const n = (v: unknown) => Number(v ?? 0);
const weekdayOf = (ymd: string) => new Date(`${ymd}T12:00:00.000Z`).getUTCDay();

export async function chatDashboard(ctx: TenantContext, opts: { days?: number; now?: Date } = {}) {
  assertCan(ctx, "whatsapp:manage");
  const org = ctx.organizationId;
  const tz = ctx.timezone;
  const days = Math.min(Math.max(opts.days ?? 7, 1), 31);
  const now = opts.now ?? new Date();
  const today = todayYmd(tz, now);
  const firstDay = addDays(today, -(days - 1));
  const heatFirstDay = addDays(today, -29);
  const dayList = Array.from({ length: days }, (_, i) => addDays(firstDay, i));

  const [unresolved, queues, statusRows, created, cumulativeBase, msgs, starts, createdHeat, times, resolve, members] = await Promise.all([
    db.$queryRaw<{ assigned_to_id: string | null; queue_id: string | null; service_status: string; total: bigint }[]>`
      SELECT assigned_to_id, queue_id, service_status, count(*) AS total FROM whatsapp_conversations
      WHERE organization_id = ${org}::uuid AND service_status IN ('OPEN','IN_SERVICE','WAITING')
      GROUP BY 1, 2, 3`,
    db.whatsappQueue.findMany({ where: { organizationId: org, active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.$queryRaw<{ service_status: string; total: bigint }[]>`
      SELECT service_status, count(*) AS total FROM whatsapp_conversations WHERE organization_id = ${org}::uuid GROUP BY 1`,
    db.$queryRaw<{ day: string; total: bigint }[]>`
      SELECT to_char(created_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day, count(*) AS total FROM whatsapp_conversations
      WHERE organization_id = ${org}::uuid AND created_at >= (${firstDay}::date)::timestamp AT TIME ZONE ${tz}
      GROUP BY 1`,
    db.$queryRaw<{ total: bigint }[]>`
      SELECT count(*) AS total FROM whatsapp_conversations
      WHERE organization_id = ${org}::uuid AND created_at < (${firstDay}::date)::timestamp AT TIME ZONE ${tz}`,
    db.$queryRaw<{ day: string; direction: string; total: bigint }[]>`
      SELECT to_char(created_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day, direction, count(*) AS total FROM whatsapp_messages
      WHERE organization_id = ${org}::uuid AND direction IN ('IN','OUT') AND historical = false
        AND created_at >= (${firstDay}::date)::timestamp AT TIME ZONE ${tz}
      GROUP BY 1, 2`,
    // Atendimentos iniciados: 1ª mensagem recebida da conversa ou recebida após o intervalo de reabertura do número.
    db.$queryRaw<{ day: string; dow: number; hour: number; total: bigint }[]>`
      WITH m AS (
        SELECT m.created_at, m.direction, a.reopen_after_minutes,
               lag(m.created_at) OVER (PARTITION BY m.conversation_id ORDER BY m.created_at) AS prev
        FROM whatsapp_messages m
        JOIN whatsapp_conversations c ON c.id = m.conversation_id
        JOIN whatsapp_accounts a ON a.id = c.account_id
        WHERE m.organization_id = ${org}::uuid AND m.direction IN ('IN','OUT') AND m.historical = false
          AND m.created_at >= ((${heatFirstDay}::date)::timestamp AT TIME ZONE ${tz}) - interval '8 days'
      )
      SELECT to_char(created_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day,
             extract(dow FROM created_at AT TIME ZONE ${tz})::int AS dow,
             extract(hour FROM created_at AT TIME ZONE ${tz})::int AS hour,
             count(*) AS total
      FROM m
      WHERE direction = 'IN' AND (prev IS NULL OR created_at - prev >= reopen_after_minutes * interval '1 minute')
        AND created_at >= (${heatFirstDay}::date)::timestamp AT TIME ZONE ${tz}
      GROUP BY 1, 2, 3`,
    db.$queryRaw<{ dow: number; hour: number; total: bigint }[]>`
      SELECT extract(dow FROM created_at AT TIME ZONE ${tz})::int AS dow, extract(hour FROM created_at AT TIME ZONE ${tz})::int AS hour, count(*) AS total
      FROM whatsapp_conversations
      WHERE organization_id = ${org}::uuid AND created_at >= (${heatFirstDay}::date)::timestamp AT TIME ZONE ${tz} AND created_at < ${now}
      GROUP BY 1, 2`,
    // Duração de cada período concluído numa situação (do evento que entrou até o seguinte), agrupada pelo dia em que terminou.
    db.$queryRaw<{ day: string; status: string; avg_minutes: number; total: bigint }[]>`
      WITH e AS (
        SELECT to_status, created_at, lead(created_at) OVER (PARTITION BY conversation_id ORDER BY created_at, id) AS ended_at
        FROM whatsapp_service_status_events
        WHERE organization_id = ${org}::uuid AND created_at >= ((${firstDay}::date)::timestamp AT TIME ZONE ${tz}) - interval '60 days'
      )
      SELECT to_char(ended_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day, to_status AS status,
             avg(extract(epoch FROM ended_at - created_at) / 60)::float8 AS avg_minutes, count(*) AS total
      FROM e
      WHERE ended_at IS NOT NULL AND to_status IN ('OPEN','IN_SERVICE','WAITING')
        AND ended_at >= (${firstDay}::date)::timestamp AT TIME ZONE ${tz}
      GROUP BY 1, 2`,
    // Tempo até resolver/fechar: do último "Aberto" anterior até a entrada em Resolvido/Fechado.
    db.$queryRaw<{ day: string; avg_minutes: number; total: bigint }[]>`
      SELECT to_char(r.created_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day,
             avg(extract(epoch FROM r.created_at - o.created_at) / 60)::float8 AS avg_minutes, count(*) AS total
      FROM whatsapp_service_status_events r
      JOIN LATERAL (
        SELECT created_at FROM whatsapp_service_status_events o
        WHERE o.conversation_id = r.conversation_id AND o.to_status = 'OPEN' AND (o.created_at, o.id) < (r.created_at, r.id)
        ORDER BY o.created_at DESC, o.id DESC LIMIT 1
      ) o ON true
      WHERE r.organization_id = ${org}::uuid AND r.to_status IN ('RESOLVED','CLOSED') AND r.from_status NOT IN ('RESOLVED','CLOSED')
        AND r.created_at >= (${firstDay}::date)::timestamp AT TIME ZONE ${tz}
      GROUP BY 1`,
    db.membership.findMany({
      where: { organizationId: org, status: "ACTIVE", role: { permissions: { has: "whatsapp:read" } } },
      orderBy: { user: { name: "asc" } },
      select: {
        user: {
          select: {
            id: true, name: true, email: true, lastLoginAt: true,
            sessions: { where: { revokedAt: null }, orderBy: { lastSeenAt: "desc" }, take: 1, select: { lastSeenAt: true, expiresAt: true } },
          },
        },
      },
    }),
  ]);

  // ---- usuários e presença ----
  const users = members.map(({ user }) => {
    const s = user.sessions[0];
    const online = Boolean(s && s.expiresAt > now && now.getTime() - s.lastSeenAt.getTime() <= ONLINE_WINDOW_MS);
    return { id: user.id, name: user.name, email: user.email, online, lastLoginAt: user.lastLoginAt, lastSeenAt: s?.lastSeenAt ?? null };
  });
  const userById = new Map(users.map((u) => [u.id, u]));

  // ---- chats não resolvidos ----
  const rows = new Map<string, UnresolvedRow>();
  const row = (key: string, init: () => Omit<UnresolvedRow, "open" | "inService" | "waiting" | "total">) => {
    let r = rows.get(key);
    if (!r) rows.set(key, (r = { ...init(), open: 0, inService: 0, waiting: 0, total: 0 }));
    return r;
  };
  row("none", () => ({ key: "none", kind: "NONE", name: "Ninguém delegado", email: null, online: false }));
  for (const q of queues) row(`q:${q.id}`, () => ({ key: `q:${q.id}`, kind: "QUEUE", name: q.name, email: null, online: false }));
  for (const u of users) row(`u:${u.id}`, () => ({ key: `u:${u.id}`, kind: "USER", name: u.name, email: u.email, online: u.online }));
  const missingUserIds = unresolved.map((r) => r.assigned_to_id).filter((id): id is string => Boolean(id && !userById.has(id)));
  const missingUsers = missingUserIds.length
    ? await db.user.findMany({ where: { id: { in: [...new Set(missingUserIds)] } }, select: { id: true, name: true, email: true } })
    : [];
  const extraName = new Map(missingUsers.map((u) => [u.id, u]));
  for (const r of unresolved) {
    const target = r.assigned_to_id
      ? row(`u:${r.assigned_to_id}`, () => ({ key: `u:${r.assigned_to_id}`, kind: "USER", name: extraName.get(r.assigned_to_id!)?.name ?? "Usuário removido", email: extraName.get(r.assigned_to_id!)?.email ?? null, online: false }))
      : r.queue_id && rows.has(`q:${r.queue_id}`)
        ? rows.get(`q:${r.queue_id}`)!
        : rows.get("none")!;
    const v = n(r.total);
    if (r.service_status === "OPEN") target.open += v;
    else if (r.service_status === "IN_SERVICE") target.inService += v;
    else target.waiting += v;
    target.total += v;
  }
  const unresolvedRows = [...rows.values()].sort((a, b) => {
    const rank = { NONE: 0, QUEUE: 1, USER: 2 } as const;
    return rank[a.kind] - rank[b.kind] || (a.kind === "USER" ? b.total - a.total || a.name.localeCompare(b.name, "pt-BR") : 0);
  });
  const unresolvedTotals = unresolvedRows.reduce((t, r) => ({ open: t.open + r.open, inService: t.inService + r.inService, waiting: t.waiting + r.waiting, total: t.total + r.total }), { open: 0, inService: 0, waiting: 0, total: 0 });

  // ---- situação de todas as conversas ----
  const statusCount = (s: string) => n(statusRows.find((r) => r.service_status === s)?.total);
  const status = { open: statusCount("OPEN"), inService: statusCount("IN_SERVICE"), waiting: statusCount("WAITING"), resolved: statusCount("RESOLVED"), closed: statusCount("CLOSED"), undefined: statusCount("UNDEFINED") };

  // ---- séries diárias ----
  const label = (ymd: string) => `${WEEKDAYS[weekdayOf(ymd)]} ${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;
  const createdBy = new Map(created.map((r) => [r.day, n(r.total)]));
  const startsBy = new Map<string, number>();
  for (const r of starts) startsBy.set(r.day, (startsBy.get(r.day) ?? 0) + n(r.total));
  let running = n(cumulativeBase[0]?.total);
  const series: DaySeries[] = dayList.map((day) => {
    running += createdBy.get(day) ?? 0;
    return {
      day, label: label(day),
      newChats: createdBy.get(day) ?? 0,
      attendances: startsBy.get(day) ?? 0,
      sent: n(msgs.find((m) => m.day === day && m.direction === "OUT")?.total),
      received: n(msgs.find((m) => m.day === day && m.direction === "IN")?.total),
      cumulative: running,
    };
  });
  const sum = (k: keyof Pick<DaySeries, "newChats" | "attendances" | "sent" | "received">) => series.reduce((t, d) => t + d[k], 0);
  const totals = { newChats: sum("newChats"), attendances: sum("attendances"), sent: sum("sent"), received: sum("received") };

  // ---- mapas dia × hora (média por dia da semana nos últimos 30 dias) ----
  const weekdayOccurrences = Array(7).fill(0) as number[];
  for (let i = 0; i < 30; i++) weekdayOccurrences[weekdayOf(addDays(heatFirstDay, i))]! += 1;
  const heat = (rows: { dow: number; hour: number; total: bigint }[]) => {
    const grid = Array.from({ length: 7 }, () => Array(24).fill(0) as number[]);
    for (const r of rows) grid[n(r.dow)]![n(r.hour)]! += n(r.total);
    return grid.map((hours, dow) => hours.map((v) => Math.round((v / Math.max(weekdayOccurrences[dow] ?? 1, 1)) * 100) / 100));
  };
  const heatmaps = { created: heat(createdHeat), started: heat(starts) };

  // ---- tempos ----
  const weighted = (rs: { avg_minutes: number; total: bigint }[]) => {
    const c = rs.reduce((t, r) => t + n(r.total), 0);
    return c ? rs.reduce((t, r) => t + r.avg_minutes * n(r.total), 0) / c : null;
  };
  const timeOf = (day: string, s: string) => times.find((t) => t.day === day && t.status === s)?.avg_minutes ?? null;
  const timeSeries: TimeSeries[] = dayList.map((day) => ({
    day, label: label(day),
    open: timeOf(day, "OPEN"), inService: timeOf(day, "IN_SERVICE"), waiting: timeOf(day, "WAITING"),
    resolve: resolve.find((r) => r.day === day)?.avg_minutes ?? null,
  }));
  const timeAverages = {
    open: weighted(times.filter((t) => t.status === "OPEN")),
    inService: weighted(times.filter((t) => t.status === "IN_SERVICE")),
    waiting: weighted(times.filter((t) => t.status === "WAITING")),
    resolve: weighted(resolve),
  };

  return {
    generatedAt: now, days, firstDay, today,
    unresolved: { rows: unresolvedRows, totals: unresolvedTotals },
    status, series, totals, heatmaps, timeSeries, timeAverages,
    users,
  };
}

