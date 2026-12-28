-- Controle de assinaturas: documentos (procuração, contrato…) enviados para assinar e quanto tempo estão pendentes.
CREATE TYPE "SignatureStatus" AS ENUM ('PENDING', 'SIGNED', 'REFUSED', 'CANCELED');

CREATE TABLE "signature_requests" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "client_id" UUID,
    "case_id" UUID,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'PROCURACAO',
    "provider" TEXT NOT NULL DEFAULT 'MANUAL',
    "external_id" TEXT,
    "document_url" TEXT,
    "signed_url" TEXT,
    "signer_name" TEXT NOT NULL,
    "signer_email" TEXT,
    "signer_phone" TEXT,
    "status" "SignatureStatus" NOT NULL DEFAULT 'PENDING',
    "sent_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "remind_after_hours" INTEGER NOT NULL DEFAULT 72,
    "last_reminder_at" TIMESTAMPTZ(3),
    "reminders_count" INTEGER NOT NULL DEFAULT 0,
    "resolved_at" TIMESTAMPTZ(3),
    "notes" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    CONSTRAINT "signature_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "signature_requests_organization_id_status_sent_at_idx" ON "signature_requests"("organization_id", "status", "sent_at");
CREATE INDEX "signature_requests_organization_id_client_id_idx" ON "signature_requests"("organization_id", "client_id");
CREATE INDEX "signature_requests_organization_id_case_id_idx" ON "signature_requests"("organization_id", "case_id");
ALTER TABLE "signature_requests" ADD CONSTRAINT "signature_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "signature_requests" ADD CONSTRAINT "signature_requests_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "signature_requests" ADD CONSTRAINT "signature_requests_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE SET NULL ON UPDATE CASCADE;
