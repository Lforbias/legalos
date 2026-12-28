-- Acordo vigiado até a última parcela (só acrescenta).
CREATE TABLE "settlements" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "case_id" UUID NOT NULL,
  "client_id" UUID,
  "responsible_id" UUID NOT NULL,
  "penalty_bp" INTEGER,
  "penalty_base" TEXT NOT NULL DEFAULT 'PARCELA',
  "report_days" INTEGER,
  "notes" TEXT,
  "created_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "canceled_at" TIMESTAMPTZ(3),
  "canceled_by_id" UUID,
  CONSTRAINT "settlements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "settlements_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "settlements_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "settlements_organization_id_case_id_idx" ON "settlements"("organization_id", "case_id");

CREATE TABLE "settlement_installments" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "settlement_id" UUID NOT NULL,
  "number" INTEGER NOT NULL,
  "due_date" DATE NOT NULL,
  "amount_cents" BIGINT NOT NULL,
  "paid_on" DATE,
  "paid_by_id" UUID,
  "task_id" UUID,
  "overdue_alert_at" TIMESTAMPTZ(3),
  "deadline_alert_at" TIMESTAMPTZ(3),
  CONSTRAINT "settlement_installments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "settlement_installments_amount_check" CHECK ("amount_cents" > 0),
  CONSTRAINT "settlement_installments_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "settlement_installments_settlement_id_number_key" ON "settlement_installments"("settlement_id", "number");
CREATE INDEX "settlement_installments_organization_id_paid_on_due_date_idx" ON "settlement_installments"("organization_id", "paid_on", "due_date");
