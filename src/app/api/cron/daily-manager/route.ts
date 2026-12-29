import { timingSafeEqual } from "node:crypto";
import { after, NextResponse } from "next/server";
import { withJobRun } from "@/server/job-runs";
import { startDueDailyRuns } from "@/server/services/daily-manager.service";

export const dynamic = "force-dynamic";

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 24) return false;
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Gestor diário: começa a rodada dos escritórios cuja hora chegou. Cria tarefas; nunca escreve ao cliente. */
export async function POST(req: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "Agendamento não configurado." }, { status: 503 });
  if (!authorized(req)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  const r = await withJobRun("daily-manager", "CRON", async () => {
    const { work, ...totals } = await startDueDailyRuns();
    after(() => Promise.all(work.map((w) => w())));
    return totals;
  });
  return NextResponse.json(r as object);
}
