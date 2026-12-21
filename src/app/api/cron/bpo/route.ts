import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { withJobRun } from "@/server/job-runs";
import { runBpoAll, type Cadence } from "@/server/services/bpo.service";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 24) return false;
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Rotina do assistente de BPO financeiro em todos os escritórios. Agendar 1x por dia (de manhã):
 * `POST /api/cron/bpo` (diária; aos domingos roda a semanal e no dia 1 a mensal) ou `?cadence=DAILY|WEEKLY|MONTHLY`.
 * `Authorization: Bearer $CRON_SECRET`.
 */
export async function POST(req: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "Agendamento não configurado." }, { status: 503 });
  if (!authorized(req)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  const asked = new URL(req.url).searchParams.get("cadence")?.toUpperCase();
  const now = new Date();
  const cadence: Cadence = asked === "DAILY" || asked === "WEEKLY" || asked === "MONTHLY" ? asked : now.getUTCDate() === 1 ? "MONTHLY" : now.getUTCDay() === 0 ? "WEEKLY" : "DAILY";
  const r = await withJobRun("bpo", "CRON", () => runBpoAll(cadence));
  return NextResponse.json({ cadence, ...r });
}
