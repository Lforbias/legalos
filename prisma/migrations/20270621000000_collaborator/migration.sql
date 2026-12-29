-- Vínculo do colaborador e lançamento ligado a ele ("Meu financeiro").
ALTER TABLE "memberships" ADD COLUMN "employment_type" TEXT;
ALTER TABLE "finance_entries" ADD COLUMN "member_user_id" UUID;
CREATE INDEX "finance_entries_org_member_due_idx" ON "finance_entries" ("organization_id", "member_user_id", "due_date");
