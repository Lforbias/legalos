import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { withJobRun } from "@/server/job-runs";
import { reconcileItauPix } from "@/server/services/fee-pix-itau.service";
import { autoImportItauStatements } from "@/server/services/itau-statement.service";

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

/** Conferência dos Pix/boletos Itaú em aberto (cobre webhook perdido) e importação automática do extrato Itaú. `Authorization: Bearer $CRON_SECRET`. */
export async function POST(req: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "Agendamento não configurado." }, { status: 503 });
  if (!authorized(req)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  const r = await withJobRun("pix-itau", "CRON", () => reconcileItauPix());
  // extrato Itaú automático (no máximo a cada 6 horas por escritório)
  const statement = await withJobRun("itau-statement", "CRON", () => autoImportItauStatements());
  return NextResponse.json({ ...r, statement });
}
