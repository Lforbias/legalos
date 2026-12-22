import { after } from "next/server";
import { logger } from "@/lib/logging/logger";

/**
 * Pede o envio ao Google Drive logo depois que a resposta sai (sem atrasar quem enviou o arquivo). Fora de uma requisição
 * (robô, scripts, testes) `after` não existe: aí não faz nada e a rotina agendada `drive` envia em poucos minutos.
 */
export function syncToDriveSoon(documentId: string): void {
  try {
    after(async () => {
      try {
        const { runDriveAutoSync } = await import("./google-drive.service");
        await runDriveAutoSync({ documentIds: [documentId], limit: 1 });
      } catch (e) {
        logger.warn("drive.sync_soon_failed", { documentId, error: e instanceof Error ? e.message : String(e) });
      }
    });
  } catch {
    // fora de requisição: fica para a rotina agendada
  }
}

/** Depois do cadastro de um cliente: cria a pasta dele sem atrasar nem derrubar o cadastro. A rotina `drive` cobre o que falhar. */
export function ensureClientFolderSoon(clientId: string): void {
  try {
    after(async () => {
      try {
        const { ensureClientDriveFolders } = await import("./google-drive.service");
        await ensureClientDriveFolders({ clientIds: [clientId], limit: 1 });
      } catch (e) {
        logger.warn("drive.client_folder_soon_failed", { clientId, error: e instanceof Error ? e.message : String(e) });
      }
    });
  } catch {
    // fora de requisição: fica para a rotina agendada
  }
}
