-- Passagem de carteira: registro de quem passou o quê, para quem e (nas férias) quando volta.
CREATE TABLE "care_handoffs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "from_user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "return_on" DATE,
    "returned_at" TIMESTAMPTZ(3),
    "items" JSONB NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "care_handoffs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "care_handoffs_kind_check" CHECK ("kind" IN ('DEPARTURE', 'VACATION'))
);
CREATE INDEX "care_handoffs_organization_id_from_user_id_idx" ON "care_handoffs"("organization_id", "from_user_id");
ALTER TABLE "care_handoffs" ADD CONSTRAINT "care_handoffs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
