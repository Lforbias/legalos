-- Carga dos dossiês dos clientes antigos: quem mandou começar (vazio = desligada) e quem falhou. Só acrescenta.
ALTER TABLE "google_integrations"
  ADD COLUMN "dossier_load_by_id" UUID,
  ADD COLUMN "dossier_load_until" TIMESTAMPTZ(3);
CREATE TABLE "dossier_failures" (
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "next_at" TIMESTAMPTZ(3) NOT NULL,
  "last_error" TEXT NOT NULL,
  PRIMARY KEY ("organization_id", "client_id")
);
