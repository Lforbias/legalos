-- Documentos que se cobram sozinhos (só tabelas novas).
CREATE TABLE "document_reminder_settings" (
    "organization_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "interval_days" INTEGER NOT NULL DEFAULT 3,
    "max_reminders" INTEGER NOT NULL DEFAULT 3,
    "send_hour" INTEGER NOT NULL DEFAULT 9,
    "template_id" UUID,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "document_reminder_settings_pkey" PRIMARY KEY ("organization_id")
);

CREATE TABLE "document_requests" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "case_id" UUID,
    "title" TEXT NOT NULL,
    "remind_enabled" BOOLEAN NOT NULL DEFAULT false,
    "reminders_sent" INTEGER NOT NULL DEFAULT 0,
    "last_reminder_at" TIMESTAMPTZ(3),
    "last_skip_reason" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "document_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "document_request_items" (
    "pending_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "note" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "document_request_items_pkey" PRIMARY KEY ("pending_id")
);

CREATE TABLE "document_request_files" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "pending_id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "document_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "document_request_files_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "document_reminder_sends" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "wa_id" TEXT NOT NULL,
    "day" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SENDING',
    "reason" TEXT,
    "conversation_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "document_reminder_sends_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "document_requests_organization_id_client_id_idx" ON "document_requests"("organization_id", "client_id");
CREATE INDEX "document_request_items_request_id_idx" ON "document_request_items"("request_id");
CREATE UNIQUE INDEX "document_request_files_organization_id_message_id_key" ON "document_request_files"("organization_id", "message_id");
CREATE INDEX "document_request_files_request_id_idx" ON "document_request_files"("request_id");
CREATE UNIQUE INDEX "document_reminder_sends_organization_id_wa_id_day_key" ON "document_reminder_sends"("organization_id", "wa_id", "day");
CREATE INDEX "document_reminder_sends_request_id_created_at_idx" ON "document_reminder_sends"("request_id", "created_at");
CREATE INDEX "document_reminder_sends_conversation_id_idx" ON "document_reminder_sends"("conversation_id");

ALTER TABLE "document_reminder_settings" ADD CONSTRAINT "document_reminder_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "document_requests" ADD CONSTRAINT "document_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "document_request_items" ADD CONSTRAINT "document_request_items_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "document_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "document_request_files" ADD CONSTRAINT "document_request_files_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "document_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "document_reminder_sends" ADD CONSTRAINT "document_reminder_sends_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "document_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
