-- Apostas 17 (conversa exportada) e 18 (passagem do caso ao advogado). Só cria tabelas novas.
CREATE TABLE "chat_exports" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "client_id" UUID NOT NULL,
  "case_id" UUID,
  "file_name" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "storage_key" TEXT NOT NULL,
  "chat_entry" TEXT,
  "message_count" INTEGER NOT NULL,
  "uploaded_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chat_exports_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "chat_exports_organization_id_client_id_sha256_key" ON "chat_exports"("organization_id", "client_id", "sha256");
ALTER TABLE "chat_exports" ADD CONSTRAINT "chat_exports_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "chat_export_messages" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "export_id" UUID NOT NULL,
  "seq" INTEGER NOT NULL,
  "sent_at" TEXT NOT NULL,
  "author" TEXT,
  "body" TEXT NOT NULL,
  "media_name" TEXT,
  "media_entry" TEXT,
  "marked" BOOLEAN NOT NULL DEFAULT false,
  "transcript" TEXT,
  CONSTRAINT "chat_export_messages_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "chat_export_messages_export_id_seq_key" ON "chat_export_messages"("export_id", "seq");
ALTER TABLE "chat_export_messages" ADD CONSTRAINT "chat_export_messages_export_id_fkey" FOREIGN KEY ("export_id") REFERENCES "chat_exports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "case_intakes" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "case_id" UUID NOT NULL,
  "lawyer_id" UUID NOT NULL,
  "sent_by_id" UUID NOT NULL,
  "told" TEXT NOT NULL,
  "promised" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "reason" TEXT,
  "added_member" BOOLEAN NOT NULL DEFAULT false,
  "sent_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "due_on" DATE NOT NULL,
  "decided_at" TIMESTAMPTZ(3),
  "escalated_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "case_intakes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "case_intakes_organization_id_case_id_idx" ON "case_intakes"("organization_id", "case_id");
CREATE INDEX "case_intakes_organization_id_lawyer_id_status_idx" ON "case_intakes"("organization_id", "lawyer_id", "status");
CREATE INDEX "case_intakes_status_due_on_idx" ON "case_intakes"("status", "due_on");
-- um caso só tem uma passagem em aberto por vez
CREATE UNIQUE INDEX "case_intakes_open_key" ON "case_intakes"("case_id") WHERE "status" IN ('PENDING', 'RETURNED');
ALTER TABLE "case_intakes" ADD CONSTRAINT "case_intakes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
