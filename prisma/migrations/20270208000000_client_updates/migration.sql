-- Cliente informado: mensagem sugerida ao cliente a cada movimentação relevante (aprovada por uma pessoa antes de sair).
CREATE TABLE "client_updates" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "case_id" UUID NOT NULL REFERENCES "cases"("id") ON DELETE CASCADE,
  "case_event_id" UUID NOT NULL REFERENCES "case_events"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "text" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING','SENT','DISMISSED')),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "handled_at" TIMESTAMPTZ(3),
  "handled_by_id" UUID
);
CREATE UNIQUE INDEX "client_updates_event_client_key" ON "client_updates"("case_event_id", "client_id");
CREATE INDEX "client_updates_org_status_idx" ON "client_updates"("organization_id", "status");
