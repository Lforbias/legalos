/** Admin do SaaS: retenção por mês de entrada e alerta de número fora do normal. Só contagens, sem contas de teste. */
import { db } from "@/lib/db/client";
import { assertPlatform, type PlatformCtx } from "./platform.service";
import { testScope } from "./test-accounts";

const DAY = 86_400_000;
const monthKey = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).format(d).slice(0, 7);

export type Cohort = { month: string; size: number; kept: (number | null)[] };

/** Para cada mês de entrada, quantos escritórios tiveram alguma ação de uma pessoa nos meses seguintes. */
export async function retentionCohorts(pc: PlatformCtx, months = 6, now = new Date()): Promise<Cohort[]> {
  await assertPlatform(pc);
  const [y, m] = monthKey(now).split("-").map(Number) as [number, number];
  const keys = Array.from({ length: months }, (_, i) => new Date(Date.UTC(y, m - 1 - (months - 1 - i), 15)).toISOString().slice(0, 7));
  const since = new Date(`${keys[0]}-01T00:00:00-03:00`);
  const orgs = await db.organization.findMany({ where: { deletedAt: null, isTestAccount: false, createdAt: { gte: since } }, select: { id: true, createdAt: true } });
  const active = await db.$queryRaw<{ org: string; month: string }[]>`
    SELECT DISTINCT organization_id::text AS org, to_char(created_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') AS month
    FROM audit_logs WHERE created_at >= ${since} AND organization_id IS NOT NULL AND user_id IS NOT NULL AND action NOT LIKE 'platform.%'`;
  const seen = new Set(active.map((a) => `${a.org} ${a.month}`));
  return keys.map((month, i) => {
    const cohort = orgs.filter((o) => monthKey(o.createdAt) === month);
    const kept = keys.map((_, k) => (i + k < keys.length && cohort.length ? cohort.filter((o) => seen.has(`${o.id} ${keys[i + k]}`)).length : null));
    return { month, size: cohort.length, kept };
  });
}

export type Anomaly = { label: string; yesterday: number; average: number; direction: "alta" | "queda"; href: string };

/** Só acusa mudança grande o bastante para não virar ruído em base pequena. */
export function unusual(yesterday: number, average: number): "alta" | "queda" | null {
  if (yesterday >= average * 2 && yesterday - average >= 5) return "alta";
  if (average >= 5 && yesterday <= average * 0.4) return "queda";
  return null;
}

export async function anomalies(pc: PlatformCtx, now = new Date()): Promise<Anomaly[]> {
  await assertPlatform(pc);
  const test = await testScope();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
  const end = new Date(`${today}T00:00:00-03:00`);
  const y = { gte: new Date(end.getTime() - DAY), lt: end };
  const before = { gte: new Date(end.getTime() - 15 * DAY), lt: y.gte };
  const user = { OR: [{ userId: null }, { userId: { notIn: test.userIds } }] };
  const series = [
    { label: "Cadastros de usuário", href: "/admin/usuarios", count: (createdAt: typeof y) => db.user.count({ where: { createdAt, id: { notIn: test.userIds } } }) },
    { label: "Logins", href: "/admin/auditoria?acao=auth.login", count: (createdAt: typeof y) => db.auditLog.count({ where: { createdAt, action: "auth.login", result: "SUCCESS", ...user } }) },
    { label: "Logins com falha", href: "/admin/auditoria?acao=auth.login&resultado=FAILURE", count: (createdAt: typeof y) => db.auditLog.count({ where: { createdAt, action: "auth.login", result: "FAILURE", ...user } }) },
    { label: "Erros do servidor", href: "/admin/developer?aba=erros", count: (createdAt: typeof y) => db.appError.count({ where: { createdAt } }) },
  ];
  const out: Anomaly[] = [];
  for (const s of series) {
    const [yesterday, total] = await Promise.all([s.count(y), s.count(before)]);
    const average = total / 14;
    const direction = unusual(yesterday, average);
    if (direction) out.push({ label: s.label, yesterday, average: Math.round(average), direction, href: s.href });
  }
  return out;
}
