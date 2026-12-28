"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { createClientDriveFolder, deleteDriveIntegration, disconnectDrive, includeOldDocumentsInDrive, retryDriveFailures, setDriveAutoSync, pullDocumentFromDrive, saveDriveCredentials, sendDocumentToDrive, setClientDriveFolder, setDriveEnabled, unlinkDocumentDrive } from "@/server/services/google-drive.service";
import { startOfficeImport, stopOfficeImport } from "@/server/services/office-import.service";
import { setDossierLoad } from "@/server/services/dossier-load.service";
import { requireTenant } from "@/server/session";

const credSchema = z.object({ clientId: z.string().max(300), clientSecret: z.string().max(300), folderName: z.string().max(100).nullable().optional() });

export async function saveDriveCredentialsAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await saveDriveCredentials(ctx, parse(credSchema, input));
    revalidatePath("/integracoes");
    return undefined;
  });
}
export async function setDriveEnabledAction(enabled: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setDriveEnabled(ctx, parse(z.boolean(), enabled));
    revalidatePath("/integracoes");
    return undefined;
  });
}
export async function disconnectDriveAction(): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await disconnectDrive(ctx);
    revalidatePath("/integracoes");
    return undefined;
  });
}
export async function deleteDriveAction(): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await deleteDriveIntegration(ctx);
    revalidatePath("/integracoes");
    return undefined;
  });
}
export async function sendToDriveAction(documentId: string, asGoogleDoc: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await sendDocumentToDrive(ctx, parse(uuidSchema, documentId), { asGoogleDoc: parse(z.boolean(), asGoogleDoc) });
    revalidatePath(`/documentos/${documentId}`);
    return undefined;
  });
}
export async function pullFromDriveAction(documentId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await pullDocumentFromDrive(ctx, parse(uuidSchema, documentId));
    revalidatePath(`/documentos/${documentId}`);
    return undefined;
  });
}
export async function unlinkDriveAction(documentId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await unlinkDocumentDrive(ctx, parse(uuidSchema, documentId));
    revalidatePath(`/documentos/${documentId}`);
    return undefined;
  });
}


export async function setClientDriveFolderAction(clientId: string, folder: string | null): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const id = parse(uuidSchema, clientId);
    await setClientDriveFolder(ctx, id, parse(z.string().trim().min(1).max(1000).nullable(), folder));
    revalidatePath(`/clientes/${id}`);
    return undefined;
  });
}

export async function createClientDriveFolderAction(clientId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const id = parse(uuidSchema, clientId);
    await createClientDriveFolder(ctx, id);
    revalidatePath(`/clientes/${id}`);
    revalidatePath(`/crm`);
    return undefined;
  });
}

export async function setDriveAutoSyncAction(enabled: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setDriveAutoSync(ctx, parse(z.boolean(), enabled));
    revalidatePath("/integracoes");
    return undefined;
  });
}

export async function setDossierLoadAction(on: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setDossierLoad(ctx, parse(z.boolean(), on));
    revalidatePath("/integracoes");
    return undefined;
  });
}

export async function includeOldDocumentsInDriveAction(): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await includeOldDocumentsInDrive(ctx);
    revalidatePath("/integracoes");
    return undefined;
  });
}

export async function retryDriveFailuresAction(): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await retryDriveFailures(ctx);
    revalidatePath("/integracoes");
    return undefined;
  });
}

export async function startOfficeImportAction(link: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await startOfficeImport(ctx, parse(z.string().max(500), link));
    revalidatePath("/integracoes");
    return undefined;
  });
}
export async function stopOfficeImportAction(): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await stopOfficeImport(ctx);
    revalidatePath("/integracoes");
    return undefined;
  });
}
