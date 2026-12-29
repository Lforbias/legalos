-- Comissão automática sobre honorários recebidos (configurável por escritório; nasce desligada).
CREATE TABLE "commission_settings" (
  "organization_id" UUID PRIMARY KEY REFERENCES "organizations"("id") ON DELETE CASCADE,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "base" TEXT NOT NULL DEFAULT 'RECEIPT',
  "due_rule" TEXT NOT NULL DEFAULT 'NEXT_MONTH',
  "due_day" INTEGER NOT NULL DEFAULT 5,
  "default_percent" DECIMAL(5,2),
  "use_case_responsible" BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE "commission_shares" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "entry_id" UUID NOT NULL REFERENCES "finance_entries"("id") ON DELETE CASCADE,
  "user_id" UUID NOT NULL,
  "percent" DECIMAL(5,2)
);
CREATE UNIQUE INDEX "commission_shares_entry_user_key" ON "commission_shares" ("entry_id", "user_id");
ALTER TABLE "memberships" ADD COLUMN "commission_percent" DECIMAL(5,2);
ALTER TABLE "finance_entries" ADD COLUMN "commission_source_id" UUID;
ALTER TABLE "finance_entries" ADD COLUMN "commission_key" TEXT;
CREATE UNIQUE INDEX "finance_entries_commission_live_key" ON "finance_entries" ("commission_source_id", "commission_key") WHERE "status" <> 'CANCELED';
