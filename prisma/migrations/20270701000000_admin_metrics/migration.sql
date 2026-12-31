ALTER TABLE "organizations" ADD COLUMN "is_test_account" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "platform_metrics_settings" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "activation_milestone" TEXT,
  "daily_digest_enabled" BOOLEAN NOT NULL DEFAULT false,
  "daily_digest_sent_on" TEXT,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_metrics_settings_pkey" PRIMARY KEY ("id")
);
