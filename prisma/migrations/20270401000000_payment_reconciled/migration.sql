-- Conciliação manual da baixa no fluxo de caixa, inclusive sem extrato bancário.
ALTER TABLE "finance_payments" ADD COLUMN "reconciled_at" TIMESTAMPTZ(3);
ALTER TABLE "finance_payments" ADD COLUMN "reconciled_by_id" UUID;
