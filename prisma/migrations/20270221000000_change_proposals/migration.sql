-- Fila de aprovação: cada mudança é proposta, aprovada (ou recusada) pelo administrador da plataforma e só então feita.
CREATE TYPE "ChangeProposalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'DONE');

CREATE TABLE "change_proposals" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "area" TEXT NOT NULL,
    "status" "ChangeProposalStatus" NOT NULL DEFAULT 'PENDING',
    "admin_note" TEXT,
    "result_note" TEXT,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "done_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "change_proposals_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "change_proposals_status_created_at_idx" ON "change_proposals"("status", "created_at");
