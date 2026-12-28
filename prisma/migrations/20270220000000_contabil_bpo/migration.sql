-- Contabilidade (plano de contas, razão de partida dobrada, fechamento de período) e assistente de BPO financeiro.
CREATE TYPE "LedgerAccountType" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE');
CREATE TYPE "JournalSource" AS ENUM ('ENTRY', 'PAYMENT', 'OPENING', 'THIRD_PARTY', 'MANUAL');
CREATE TYPE "PeriodStatus" AS ENUM ('OPEN', 'CLOSED');
CREATE TYPE "ReviewKind" AS ENUM ('CLASSIFY_STATEMENT_LINE', 'OVERDUE_RECEIVABLE', 'MISSING_LINK', 'MISSING_NFSE', 'CASH_RISK', 'DUPLICATE_SUSPECT', 'PERIOD_BLOCKER');
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'DISMISSED');

ALTER TABLE "finance_categories" ADD COLUMN "ledger_account_id" UUID;
ALTER TABLE "finance_entries" ADD COLUMN "nfse_number" TEXT;

CREATE TABLE "ledger_accounts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "LedgerAccountType" NOT NULL,
    "synthetic" BOOLEAN NOT NULL DEFAULT false,
    "third_party" BOOLEAN NOT NULL DEFAULT false,
    "system" BOOLEAN NOT NULL DEFAULT false,
    "finance_account_id" UUID,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ledger_accounts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ledger_accounts_organization_id_code_key" ON "ledger_accounts"("organization_id", "code");
CREATE UNIQUE INDEX "ledger_accounts_organization_id_finance_account_id_key" ON "ledger_accounts"("organization_id", "finance_account_id");
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "journal_entries" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "source" "JournalSource" NOT NULL,
    "source_id" TEXT,
    "fingerprint" TEXT NOT NULL,
    "reversal_of_id" UUID,
    "late" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "journal_entries_reversal_of_id_key" ON "journal_entries"("reversal_of_id");
CREATE INDEX "journal_entries_organization_id_date_idx" ON "journal_entries"("organization_id", "date");
CREATE INDEX "journal_entries_organization_id_source_source_id_idx" ON "journal_entries"("organization_id", "source", "source_id");
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reversal_of_id_fkey" FOREIGN KEY ("reversal_of_id") REFERENCES "journal_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "journal_lines" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "ledger_account_id" UUID NOT NULL,
    "debit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "client_id" UUID,
    "case_id" UUID,
    "cost_center_id" UUID,
    "memo" TEXT,
    CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "journal_lines_one_side" CHECK ("debit" >= 0 AND "credit" >= 0 AND ("debit" = 0 OR "credit" = 0))
);
CREATE INDEX "journal_lines_organization_id_ledger_account_id_idx" ON "journal_lines"("organization_id", "ledger_account_id");
CREATE INDEX "journal_lines_entry_id_idx" ON "journal_lines"("entry_id");
CREATE INDEX "journal_lines_organization_id_client_id_idx" ON "journal_lines"("organization_id", "client_id");
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "journal_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_ledger_account_id_fkey" FOREIGN KEY ("ledger_account_id") REFERENCES "ledger_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "accounting_periods" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "status" "PeriodStatus" NOT NULL DEFAULT 'OPEN',
    "closed_at" TIMESTAMPTZ(3),
    "closed_by_id" UUID,
    "reopened_at" TIMESTAMPTZ(3),
    "reopened_by_id" UUID,
    "reopen_reason" TEXT,
    "snapshot" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_periods_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "accounting_periods_organization_id_month_key" ON "accounting_periods"("organization_id", "month");
ALTER TABLE "accounting_periods" ADD CONSTRAINT "accounting_periods_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "classification_rules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" "FinanceEntryKind" NOT NULL,
    "pattern" TEXT NOT NULL,
    "category_id" UUID,
    "cost_center_id" UUID,
    "client_id" UUID,
    "hits" INTEGER NOT NULL DEFAULT 1,
    "source" TEXT NOT NULL DEFAULT 'LEARNED',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "classification_rules_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "classification_rules_organization_id_kind_pattern_key" ON "classification_rules"("organization_id", "kind", "pattern");
ALTER TABLE "classification_rules" ADD CONSTRAINT "classification_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "review_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" "ReviewKind" NOT NULL,
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "subject_type" TEXT NOT NULL,
    "subject_id" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "suggestion" JSONB,
    "confidence" INTEGER,
    "amount" DECIMAL(14,2),
    "resolved_at" TIMESTAMPTZ(3),
    "resolved_by_id" UUID,
    "resolution_note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "review_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "review_items_organization_id_dedupe_key_key" ON "review_items"("organization_id", "dedupe_key");
CREATE INDEX "review_items_organization_id_status_kind_idx" ON "review_items"("organization_id", "status", "kind");
ALTER TABLE "review_items" ADD CONSTRAINT "review_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "bpo_runs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "cadence" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bpo_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "bpo_runs_organization_id_created_at_idx" ON "bpo_runs"("organization_id", "created_at" DESC);
ALTER TABLE "bpo_runs" ADD CONSTRAINT "bpo_runs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Integridade no banco: (1) todo lançamento fecha (débitos = créditos), conferido no fim da transação;
-- (2) mês fechado é imutável: nenhum lançamento daquele mês entra, muda ou sai.
CREATE FUNCTION journal_entry_balanced() RETURNS trigger AS $$
DECLARE
  d NUMERIC;
  c NUMERIC;
BEGIN
  SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0) INTO d, c FROM journal_lines WHERE entry_id = NEW.entry_id;
  IF d <> c THEN
    RAISE EXCEPTION 'Lançamento contábil desbalanceado (débitos % ≠ créditos %)', d, c USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT OR UPDATE ON journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_entry_balanced();

CREATE FUNCTION journal_entry_period_lock() RETURNS trigger AS $$
DECLARE
  d DATE;
  org UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN d := OLD.date; org := OLD.organization_id; ELSE d := NEW.date; org := NEW.organization_id; END IF;
  IF EXISTS (SELECT 1 FROM accounting_periods WHERE organization_id = org AND month = to_char(d, 'YYYY-MM') AND status = 'CLOSED') THEN
    RAISE EXCEPTION 'O mês % está fechado: lançamentos desse mês não podem ser criados, alterados ou apagados.', to_char(d, 'MM/YYYY') USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.date IS DISTINCT FROM NEW.date AND EXISTS (SELECT 1 FROM accounting_periods WHERE organization_id = org AND month = to_char(OLD.date, 'YYYY-MM') AND status = 'CLOSED') THEN
    RAISE EXCEPTION 'O mês % está fechado.', to_char(OLD.date, 'MM/YYYY') USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER journal_entries_period_lock
  BEFORE INSERT OR UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION journal_entry_period_lock();

CREATE FUNCTION journal_line_period_lock() RETURNS trigger AS $$
DECLARE
  d DATE;
  org UUID;
  eid UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN eid := OLD.entry_id; ELSE eid := NEW.entry_id; END IF;
  SELECT date, organization_id INTO d, org FROM journal_entries WHERE id = eid;
  IF d IS NOT NULL AND EXISTS (SELECT 1 FROM accounting_periods WHERE organization_id = org AND month = to_char(d, 'YYYY-MM') AND status = 'CLOSED') THEN
    RAISE EXCEPTION 'O mês % está fechado: as linhas desse mês não podem ser alteradas.', to_char(d, 'MM/YYYY') USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER journal_lines_period_lock
  BEFORE INSERT OR UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION journal_line_period_lock();
