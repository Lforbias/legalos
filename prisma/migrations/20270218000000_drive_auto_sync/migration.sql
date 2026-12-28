-- Google Drive: envio automático dos documentos (pasta do cliente / do processo), com fila de nova tentativa.
-- Escritórios que já usam o Drive passam a enviar sozinhos só os documentos novos (auto_sync_from = agora);
-- os antigos vão quando o escritório pedir ("enviar os documentos que já estavam guardados").
ALTER TABLE "google_integrations" ADD COLUMN "auto_sync" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "google_integrations" ADD COLUMN "auto_sync_from" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP;

CREATE TABLE "case_drive_folders" (
    "case_id" UUID NOT NULL,
    "folder_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parent_id" TEXT NOT NULL,
    CONSTRAINT "case_drive_folders_pkey" PRIMARY KEY ("case_id")
);
ALTER TABLE "case_drive_folders" ADD CONSTRAINT "case_drive_folders_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "document_drive_syncs" (
    "document_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "document_drive_syncs_pkey" PRIMARY KEY ("document_id")
);
CREATE INDEX "document_drive_syncs_organization_id_status_idx" ON "document_drive_syncs"("organization_id", "status");
ALTER TABLE "document_drive_syncs" ADD CONSTRAINT "document_drive_syncs_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
