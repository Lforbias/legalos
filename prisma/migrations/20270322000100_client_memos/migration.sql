-- Recados na ficha do cliente (ligação, visita): texto, para quem é, quem anotou e quando. Só acrescenta.
CREATE TABLE "client_memos" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL REFERENCES "clients"("id") ON DELETE CASCADE,
  "author_id" UUID,
  "recipient_id" UUID,
  "body" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("id")
);
CREATE INDEX "client_memos_organization_id_client_id_created_at_idx" ON "client_memos"("organization_id", "client_id", "created_at" DESC);
