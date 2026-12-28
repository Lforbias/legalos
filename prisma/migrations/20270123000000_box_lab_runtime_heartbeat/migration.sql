CREATE TABLE "box_lab_runtimes" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "installation_id" UUID NOT NULL,
  "label" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'online',
  "session_state" TEXT NOT NULL,
  "adapters" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "automatic_transfer" BOOLEAN NOT NULL DEFAULT false,
  "last_sync_at" TIMESTAMPTZ(3),
  "last_heartbeat_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "api_key_id" UUID,
  "updated_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "box_lab_runtimes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "box_lab_runtimes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "box_lab_runtimes_org_installation_key" ON "box_lab_runtimes"("organization_id", "installation_id");
CREATE INDEX "box_lab_runtimes_organization_id_last_heartbeat_at_idx" ON "box_lab_runtimes"("organization_id", "last_heartbeat_at" DESC);
