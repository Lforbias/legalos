-- Fila e situação da consulta automática ao DataJud por processo.
-- CreateTable
CREATE TABLE "case_datajud_states" (
    "case_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "queued_at" TIMESTAMPTZ(3),
    "queued_by_id" UUID,
    "started_at" TIMESTAMPTZ(3),
    "attempted_at" TIMESTAMPTZ(3),
    "next_at" TIMESTAMPTZ(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "error_code" TEXT,
    "error_message" TEXT,
    "warning" TEXT,
    "instances" JSONB NOT NULL DEFAULT '[]',

CONSTRAINT "case_datajud_states_pkey" PRIMARY KEY ("case_id")
);

-- CreateIndex
CREATE INDEX "case_datajud_states_organization_id_idx" ON "case_datajud_states"("organization_id");

-- CreateIndex
CREATE INDEX "case_datajud_states_queued_at_idx" ON "case_datajud_states"("queued_at");

-- CreateIndex
CREATE INDEX "case_datajud_states_next_at_idx" ON "case_datajud_states"("next_at");

-- AddForeignKey
ALTER TABLE "case_datajud_states" ADD CONSTRAINT "case_datajud_states_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case_datajud_states" ADD CONSTRAINT "case_datajud_states_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
