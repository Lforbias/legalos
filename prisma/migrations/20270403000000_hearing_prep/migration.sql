-- Modo Audiência: anotações da equipe para uma audiência (pedidos, provas, testemunhas e piso de acordo).
CREATE TABLE "hearing_preps" (
  "event_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "claims" TEXT,
  "evidence" TEXT,
  "settlement_floor" DECIMAL(14,2),
  "witnesses" JSONB NOT NULL DEFAULT '[]',
  "confirmed_for" TIMESTAMPTZ(3) NOT NULL,
  "updated_by_id" UUID,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hearing_preps_pkey" PRIMARY KEY ("event_id")
);
CREATE INDEX "hearing_preps_organization_id_idx" ON "hearing_preps"("organization_id");
ALTER TABLE "hearing_preps" ADD CONSTRAINT "hearing_preps_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "hearing_preps" ADD CONSTRAINT "hearing_preps_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "agenda_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
