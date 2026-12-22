-- Fila "A resolver": registro de que uma pessoa tratou um dinheiro recebido sem título.
CREATE TABLE "fee_money_resolutions" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "source_key" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "resolved_by_id" UUID NOT NULL,
  "resolved_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fee_money_resolutions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fee_money_resolutions_organization_id_source_key_key" ON "fee_money_resolutions"("organization_id", "source_key");
ALTER TABLE "fee_money_resolutions" ADD CONSTRAINT "fee_money_resolutions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
