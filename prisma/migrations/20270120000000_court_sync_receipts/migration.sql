-- Store normalized read-only court sync receipts and attachment states.
-- Binary files remain in the private document store and are linked after transfer.
CREATE TABLE "court_syncs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "case_id" UUID NOT NULL,
  "source" TEXT NOT NULL,
  "external_sync_id" TEXT NOT NULL,
  "contract_version" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "events_coverage" TEXT NOT NULL,
  "documents_coverage" TEXT NOT NULL,
  "cursor" TEXT,
  "counts" JSONB NOT NULL,
  "process_metadata" JSONB NOT NULL,
  "document_manifest" JSONB NOT NULL,
  "started_at" TIMESTAMPTZ(3) NOT NULL,
  "completed_at" TIMESTAMPTZ(3),
  "retrieved_at" TIMESTAMPTZ(3) NOT NULL,
  "created_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "court_syncs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "court_syncs_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "court_syncs_case_id_fkey"
    FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "court_syncs_org_case_source_sync_key"
    UNIQUE ("organization_id", "case_id", "source", "external_sync_id")
);

CREATE INDEX "court_syncs_organization_id_case_id_retrieved_at_idx"
  ON "court_syncs"("organization_id", "case_id", "retrieved_at" DESC);
