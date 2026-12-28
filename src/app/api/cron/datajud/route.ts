import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { withJobRun } from "@/server/job-runs";
import { runDatajudRoutine } from "@/server/services/datajud.service";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 24) return false;
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Andamentos do DataJud em lote: pedidos da tela primeiro, depois os processos há mais tempo sem consulta. */
export async function POST(req: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "Agendamento não configurado." }, { status: 503 });
  if (!authorized(req)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  let result: Awaited<ReturnType<typeof runDatajudRoutine>> | undefined;
  try {
    await withJobRun("datajud", "CRON", async () => {
      result = await runDatajudRoutine();
      // Várias falhas e nenhum sucesso: a execução fica registrada como erro, não como "OK".
      if (result.failed >= 3 && result.ok + result.partial === 0) throw new Error(`DataJud: ${result.failed} consultas falharam e nenhuma deu certo.`);
      return result;
    });
  } catch (e) {
    if (!result) throw e;
  }
  return NextResponse.json(result);
}
