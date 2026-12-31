import { runNudges } from "@/server/services/platform-wave12.service";
import { applyDuePrices, runCustomerPath } from "@/server/services/platform-wave11.service";
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { withJobRun } from "@/server/job-runs";
import { runAuditStream } from "@/server/services/platform-wave10.service";
import { runOpsAlerts } from "@/server/services/ops-alerts.service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 24) return false;
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** E-mail aos administradores da plataforma quando uma rotina para/falha, uma baixa falha ou há item preso. `Authorization: Bearer $CRON_SECRET`. */
export async function POST(req: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "Agendamento não configurado." }, { status: 503 });
  if (!authorized(req)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  await runCustomerPath().catch(() => null);
  await applyDuePrices().catch(() => 0);
  await runNudges().catch(() => 0);
  await runAuditStream().catch(() => 0); // a cópia falhar não pode calar os alertas; o erro fica na tela de auditoria
  return NextResponse.json(await withJobRun("ops-alerts", "CRON", () => runOpsAlerts()));
}
