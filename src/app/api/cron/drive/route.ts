import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { withJobRun } from "@/server/job-runs";
import { runDossierLoad, runDossierRefresh } from "@/server/services/dossier-load.service";
import { runOfficeImport } from "@/server/services/office-import.service";
import { runDriveRoutine } from "@/server/services/google-drive.service";
import { purgeExpiredPortalInviteSecrets } from "@/server/services/portal.service";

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

/** Envio automático ao Google Drive (documentos novos e novas versões, com reenvio) e pasta dos clientes ativos, em lotes. Disparado por agendador com `Authorization: Bearer $CRON_SECRET`. */
export async function POST(req: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "Agendamento não configurado." }, { status: 503 });
  if (!authorized(req)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  // Faxina barata, de carona: apaga o link cifrado de convites do portal que venceram.
  await purgeExpiredPortalInviteSecrets();
  const r = await withJobRun("drive", "CRON", async () => ({ ...(await runOfficeImport({ budgetMs: 25_000 })), ...(await runDriveRoutine({ limit: 40 })), ...(await runDossierRefresh({ budgetMs: 25_000 })), ...(await runDossierLoad({ budgetMs: 25_000 })) }));
  return NextResponse.json(r);
}
