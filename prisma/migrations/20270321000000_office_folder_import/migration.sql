-- Importação da pasta de clientes que o escritório já usa no Drive para os Documentos de cada cliente. Só acrescenta.
ALTER TABLE "google_integrations"
  ADD COLUMN "source_folder_id" TEXT,
  ADD COLUMN "read_granted" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "import_by_id" UUID,
  ADD COLUMN "import_until" TIMESTAMPTZ(3);
CREATE TABLE "office_folders" (
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "folder_id" TEXT NOT NULL,
  "area" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "done_at" TIMESTAMPTZ(3),
  "client_missing" BOOLEAN NOT NULL DEFAULT false,
  "skipped" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("organization_id", "folder_id")
);
