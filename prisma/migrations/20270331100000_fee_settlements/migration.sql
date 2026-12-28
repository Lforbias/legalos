-- Acerto de contas do alvará: a conta conferida (liberado, honorários, despesas, líquido) e os movimentos que ela gerou.
CREATE TABLE "fee_settlements" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "request_key" TEXT NOT NULL,
  "client_id" UUID NOT NULL,
  "case_id" UUID,
  "contract_id" UUID,
  "contract_note" TEXT,
  "gross" DECIMAL(14,2) NOT NULL,
  "fee" DECIMAL(14,2) NOT NULL,
  "expenses_total" DECIMAL(14,2) NOT NULL,
  "expenses" JSONB NOT NULL,
  "net" DECIMAL(14,2) NOT NULL,
  "received_on" DATE NOT NULL,
  "receive_journal_id" UUID,
  "fee_journal_id" UUID,
  "fee_entry_id" UUID,
  "expense_journal_id" UUID,
  "transfer_journal_id" UUID,
  "transferred_on" DATE,
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fee_settlements_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fee_settlements_organization_id_request_key_key" ON "fee_settlements"("organization_id", "request_key");
CREATE INDEX "fee_settlements_organization_id_case_id_idx" ON "fee_settlements"("organization_id", "case_id");
ALTER TABLE "fee_settlements" ADD CONSTRAINT "fee_settlements_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
