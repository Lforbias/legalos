-- Relógio da prescrição: fato que dispara o prazo de ajuizamento e data limite confirmada por advogado. Só acrescenta.
CREATE TABLE "limitation_clocks" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "lead_id" UUID,
  "case_id" UUID,
  "fact_kind" TEXT NOT NULL,
  "fact_date" DATE NOT NULL,
  "fact_note" TEXT,
  "deadline" DATE,
  "basis" TEXT,
  "confirmed_by_id" UUID,
  "confirmed_at" TIMESTAMPTZ(3),
  "closed_kind" TEXT,
  "closed_note" TEXT,
  "closed_by_id" UUID,
  "closed_at" TIMESTAMPTZ(3),
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "limitation_clocks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "limitation_clocks_owner_check" CHECK (("lead_id" IS NULL) <> ("case_id" IS NULL))
);
CREATE INDEX "limitation_clocks_organization_id_closed_at_idx" ON "limitation_clocks"("organization_id", "closed_at");
CREATE INDEX "limitation_clocks_lead_id_idx" ON "limitation_clocks"("lead_id");
CREATE INDEX "limitation_clocks_case_id_idx" ON "limitation_clocks"("case_id");
ALTER TABLE "limitation_clocks" ADD CONSTRAINT "limitation_clocks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "limitation_clocks" ADD CONSTRAINT "limitation_clocks_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "limitation_clocks" ADD CONSTRAINT "limitation_clocks_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
