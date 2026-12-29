-- Gestor diário: data que aperta (agenda, prazo ou conversa) e "Resolvido".
ALTER TABLE "daily_manager_items"
  ADD COLUMN "critical_date" DATE,
  ADD COLUMN "critical_label" TEXT,
  ADD COLUMN "resolved_at" TIMESTAMPTZ(3),
  ADD COLUMN "resolved_by_id" UUID;
