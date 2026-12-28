import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { diarioClock, expedienteClock, PAIR_WINDOW_DAYS, safest, samePair, type NoticeClock } from "@/lib/judicial/notice-clock";
import { assertCan, type TenantContext } from "@/server/context";
import { caseVisibility } from "./case.service";

const OPEN = { status: { notIn: ["PROCESSED", "DISCARDED"] as ("PROCESSED" | "DISCARDED")[] } };
const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
type Row = { id: string; sourceSystem: string | null; publishedAt: Date | null; receivedAt: Date; content: string; courtCode: string | null; caseId: string | null; caseNumber: string | null; title: string; status: string };
const SEL = { id: true, sourceSystem: true, publishedAt: true, receivedAt: true, content: true, courtCode: true, caseId: true, caseNumber: true, title: true, status: true } as const;

export function clockOf(n: Row, today: string): NoticeClock | null {
  const origin = ymd(n.publishedAt) ?? ymd(n.receivedAt);
  if (!origin) return null;
  if (n.sourceSystem === "pje" || n.sourceSystem === "eproc") return expedienteClock({ sentOn: origin, content: n.content, today, court: n.courtCode });
  if (n.sourceSystem === "djen") return diarioClock({ availableOn: origin, court: n.courtCode });
  return null;
}

const visible = (ctx: TenantContext) => ({ organizationId: ctx.organizationId, deletedAt: null, OR: [{ caseId: null }, { case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } }] });

/** Relógio de uma publicação e, se houver, o mesmo ato vindo pela outra via (DJEN × PJe/eproc). */
export async function noticeClock(ctx: TenantContext, noticeId: string, now = new Date()) {
  assertCan(ctx, "cases:read");
  const today = todayYmd(ctx.timezone, now);
  const n = await db.courtNotice.findFirst({ where: { ...visible(ctx), id: noticeId }, select: SEL });
  if (!n) return null;
  const clock = clockOf(n, today);
  if (!clock) return null;
  let twin: { id: string; title: string; clock: NoticeClock } | null = null;
  const origin = ymd(n.publishedAt) ?? ymd(n.receivedAt)!;
  if (n.caseId) {
    const other = n.sourceSystem === "djen" ? { in: ["pje", "eproc"] } : { equals: "djen" };
    const cands = await db.courtNotice.findMany({ where: { ...visible(ctx), caseId: n.caseId, id: { not: n.id }, sourceSystem: other, publishedAt: { gte: new Date(`${addDays(origin, -PAIR_WINDOW_DAYS)}T00:00:00Z`), lte: new Date(`${addDays(origin, PAIR_WINDOW_DAYS)}T00:00:00Z`) } }, select: SEL, take: 5 });
    const best = cands.filter((c) => samePair(origin, ymd(c.publishedAt)!)).sort((a, b) => Math.abs(a.publishedAt!.getTime() - n.publishedAt!.getTime()) - Math.abs(b.publishedAt!.getTime() - n.publishedAt!.getTime()))[0];
    const bc = best ? clockOf(best, today) : null;
    if (best && bc) twin = { id: best.id, title: best.title, clock: bc };
  }
  const pair = twin ? safest(clock, twin.clock) : null;
  return { clock, twin, safeStart: pair ? pair.safe.startDate : clock.startDate, safeIntimation: pair ? pair.safe.intimationDate : clock.intimationDate, conflict: Boolean(pair?.differs) };
}

/** Para a Central: expedientes abertos que viram ciência sozinhos logo e atos com datas divergentes entre as vias. */
export async function clockWatch(ctx: TenantContext, now = new Date(), horizonDays = 3) {
  assertCan(ctx, "cases:read");
  const today = todayYmd(ctx.timezone, now);
  const since = new Date(`${addDays(today, -40)}T00:00:00Z`);
  const rows = await db.courtNotice.findMany({ where: { ...visible(ctx), ...OPEN, source: "IMPORTED", sourceSystem: { in: ["pje", "eproc", "djen"] }, publishedAt: { gte: since } }, select: SEL, orderBy: { publishedAt: "asc" }, take: 2000 });
  const soon: { id: string; title: string; caseNumber: string | null; court: string | null; tacitDate: string; daysToTacit: number; startDate: string }[] = [];
  const conflicts: { id: string; twinId: string; title: string; caseNumber: string | null; starts: { via: string; start: string }[]; safe: string }[] = [];
  const byCase = new Map<string, Row[]>();
  for (const r of rows) {
    const c = clockOf(r, today);
    if (c?.state === "TACITA_PENDENTE" && c.daysToTacit !== null && c.daysToTacit <= horizonDays) soon.push({ id: r.id, title: r.title, caseNumber: r.caseNumber, court: r.courtCode, tacitDate: c.tacitDate!, daysToTacit: c.daysToTacit, startDate: c.startDate });
    if (r.caseId) byCase.set(r.caseId, [...(byCase.get(r.caseId) ?? []), r]);
  }
  for (const list of byCase.values()) {
    const djen = list.filter((r) => r.sourceSystem === "djen");
    const exp = list.filter((r) => r.sourceSystem !== "djen");
    for (const e of exp) {
      const d = djen.find((x) => samePair(ymd(x.publishedAt)!, ymd(e.publishedAt)!));
      if (!d) continue;
      const ce = clockOf(e, today)!;
      const cd = clockOf(d, today)!;
      const s = safest(cd, ce);
      if (s.differs) conflicts.push({ id: e.id, twinId: d.id, title: e.title, caseNumber: e.caseNumber, starts: [{ via: "Diário (DJEN)", start: cd.startDate }, { via: e.sourceSystem === "pje" ? "Expediente PJe" : "Expediente eproc", start: ce.startDate }], safe: s.safe.startDate });
    }
  }
  return { soon: soon.sort((a, b) => a.daysToTacit - b.daysToTacit), conflicts };
}
