-- Reportes: liga o reporte ao erro do momento e marca quando quem pediu foi avisado.
ALTER TABLE "feedback_reports" ADD COLUMN "error_ref" TEXT;
ALTER TABLE "feedback_reports" ADD COLUMN "notified_at" TIMESTAMPTZ(3);
ALTER TABLE "feedback_reports" ADD COLUMN "notified_email" BOOLEAN NOT NULL DEFAULT false;
