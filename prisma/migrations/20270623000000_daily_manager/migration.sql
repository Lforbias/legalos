-- Gestor diário do atendimento (só tabelas novas).
CREATE TABLE "daily_manager_settings" (
    "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "run_at" TEXT NOT NULL DEFAULT '08:32',
    "run_as_user_id" UUID,
    "fallback_assignee_id" UUID,
    "manual" TEXT NOT NULL DEFAULT '',
    "guide" TEXT NOT NULL DEFAULT '',
    "chase_after_days" INTEGER NOT NULL DEFAULT 15,
    "last_run_day" TEXT,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "daily_manager_settings_pkey" PRIMARY KEY ("organization_id")
);

CREATE TABLE "daily_manager_runs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "total" INTEGER NOT NULL DEFAULT 0,
    "done" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "heartbeat_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    CONSTRAINT "daily_manager_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "daily_manager_runs_organization_id_started_at_idx" ON "daily_manager_runs"("organization_id", "started_at");
-- Uma rodada por vez em cada escritório: duas ao mesmo tempo criariam tarefas em dobro.
CREATE UNIQUE INDEX "daily_manager_runs_one_running" ON "daily_manager_runs"("organization_id") WHERE "status" = 'RUNNING';

CREATE TABLE "daily_manager_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
    "run_id" UUID NOT NULL REFERENCES "daily_manager_runs"("id") ON DELETE CASCADE,
    "conversation_id" UUID NOT NULL REFERENCES "whatsapp_conversations"("id") ON DELETE CASCADE,
    "pending_of" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "suggestion" TEXT NOT NULL DEFAULT '',
    "exception" TEXT,
    "note" TEXT,
    "memory" TEXT NOT NULL DEFAULT '',
    "archive_hint" BOOLEAN NOT NULL DEFAULT false,
    "unsaved_files" INTEGER NOT NULL DEFAULT 0,
    "task_id" UUID,
    "assignee_id" UUID,
    "waiting_since" TIMESTAMPTZ(3),
    "last_message_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "daily_manager_items_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "daily_manager_items_run_id_idx" ON "daily_manager_items"("run_id");
CREATE INDEX "daily_manager_items_conversation_id_created_at_idx" ON "daily_manager_items"("conversation_id", "created_at");
