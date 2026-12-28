import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { withJobRun } from "@/server/job-runs";
import { runPushDue } from "@/server/services/push.service";
import { runSettlementAlerts } from "@/server/services/settlement.service";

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

/** Envia os avisos no celular de prazos e tarefas a vencer (texto genérico, só entre 7h e 20h). Disparado por agendador com `Authorization: Bearer $CRON_SECRET`. */
export async function POST(req: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "Agendamento não configurado." }, { status: 503 });
  if (!authorized(req)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  // parcelas de acordo sem baixa entram antes, para o aviso já sair no celular nesta mesma passada
  const r = await withJobRun("push-due", "CRON", async () => {
    const { alerts } = await runSettlementAlerts();
    return { ...(await runPushDue()), settlementAlerts: alerts };
  });
  return NextResponse.json(r);
}
