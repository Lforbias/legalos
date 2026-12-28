-- Add idempotent external-event identity without removing existing records.
-- Stop before changing the schema if earlier syncs already created duplicate keys.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "case_events"
    WHERE "external_key" IS NOT NULL
    GROUP BY "organization_id", "case_id", "external_key"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate CaseEvent external keys exist. Review and reconcile them before applying case_event_document_links.';
  END IF;
END $$;

CREATE UNIQUE INDEX "case_events_org_case_external_key_key"
  ON "case_events"("organization_id", "case_id", "external_key");

-- Composite keys let the link table enforce same-organization, same-case links.
CREATE UNIQUE INDEX "case_events_id_org_case_key"
  ON "case_events"("id", "organization_id", "case_id");
CREATE UNIQUE INDEX "documents_id_org_case_key"
  ON "documents"("id", "organization_id", "case_id");

ALTER TYPE "DocumentVersionSource" ADD VALUE IF NOT EXISTS 'COURT';

CREATE TABLE "case_event_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "case_id" UUID NOT NULL,
  "case_event_id" UUID NOT NULL,
  "document_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "case_event_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "case_event_documents_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "case_event_documents_case_id_fkey"
    FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "case_event_documents_event_case_tenant_fkey"
    FOREIGN KEY ("case_event_id", "organization_id", "case_id")
    REFERENCES "case_events"("id", "organization_id", "case_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "case_event_documents_document_case_tenant_fkey"
    FOREIGN KEY ("document_id", "organization_id", "case_id")
    REFERENCES "documents"("id", "organization_id", "case_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "case_event_documents_event_document_key" UNIQUE ("case_event_id", "document_id")
);

CREATE INDEX "case_event_documents_organization_id_case_id_idx"
  ON "case_event_documents"("organization_id", "case_id");
CREATE INDEX "case_event_documents_document_id_idx"
  ON "case_event_documents"("document_id");
