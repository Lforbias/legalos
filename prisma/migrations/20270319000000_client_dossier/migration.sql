-- Dossiê do cliente no Google Drive: o que já foi gravado, para atualizar só o que mudou e tirar o que não pode mais estar lá.
-- client_id sem chave estrangeira de propósito: o registro precisa sobreviver ao cliente apagado para o arquivo poder ser removido.
CREATE TABLE "dossier_files" (
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL,
  "path" TEXT NOT NULL,
  "drive_file_id" TEXT NOT NULL,
  "hash" TEXT NOT NULL,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  PRIMARY KEY ("organization_id", "client_id", "path")
);
