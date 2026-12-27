"use server";

import { uuidSchema } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { buildDossier } from "@/server/services/dossier.service";
import { sendDossierToDrive } from "@/server/services/dossier-drive.service";
import { driveEnabled } from "@/server/services/google-drive.service";

export async function previewDossierAction(clientId: string) {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const { files } = await buildDossier(ctx, parse(uuidSchema, clientId));
    return { files, drive: await driveEnabled(ctx) };
  });
}

export async function sendDossierAction(clientId: string) {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    return sendDossierToDrive(ctx, parse(uuidSchema, clientId));
  });
}
