-- Fila de solicitações financeiras: o combinado em texto livre que o Financeiro lê e lança.
CREATE TABLE "finance_requests" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "client_id" UUID NOT NULL,
  "case_id" UUID,
  "fee_contract_id" UUID,
  "document_id" UUID,
  "title" TEXT NOT NULL,
  "conditions" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "urgent" BOOLEAN NOT NULL DEFAULT false,
  "due_on" DATE,
  "amount" DECIMAL(14,2),
  "down_payment" DECIMAL(14,2),
  "installments" INTEGER,
  "first_due" DATE,
  "commission_user_id" UUID,
  "commission_percent" DECIMAL(5,2),
  "requested_by_id" UUID NOT NULL,
  "completed_by_id" UUID,
  "completed_at" TIMESTAMPTZ(3),
  "completion_note" TEXT,
  "thread" JSONB NOT NULL DEFAULT '[]',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX "finance_requests_org_status_idx" ON "finance_requests" ("organization_id", "status", "created_at");
ALTER TABLE "finance_entries" ADD COLUMN "request_id" UUID;
CREATE INDEX "finance_entries_request_idx" ON "finance_entries" ("request_id") WHERE "request_id" IS NOT NULL;
