-- Botão "Reportar problema / sugerir melhoria": reportes enviados pelos escritórios, tratados pela equipe da plataforma.
CREATE TYPE "FeedbackReportKind" AS ENUM ('PROBLEM', 'SUGGESTION');
CREATE TYPE "FeedbackReportStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED');

CREATE TABLE "feedback_reports" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID,
    "kind" "FeedbackReportKind" NOT NULL,
    "status" "FeedbackReportStatus" NOT NULL DEFAULT 'OPEN',
    "description" TEXT NOT NULL,
    "page_url" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "attachment_name" TEXT,
    "attachment_mime_type" TEXT,
    "attachment_size" INTEGER,
    "attachment_key" TEXT,
    "platform_note" TEXT,
    "handled_by_id" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "feedback_reports_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "feedback_reports_status_created_at_idx" ON "feedback_reports"("status", "created_at" DESC);
CREATE INDEX "feedback_reports_organization_id_created_at_idx" ON "feedback_reports"("organization_id", "created_at" DESC);
ALTER TABLE "feedback_reports" ADD CONSTRAINT "feedback_reports_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "feedback_reports" ADD CONSTRAINT "feedback_reports_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
