CREATE TABLE "box_jobs" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "case_id" UUID NOT NULL,
  "runtime_id" UUID NOT NULL,
  "request_key" TEXT NOT NULL,
  "target" TEXT NOT NULL DEFAULT 'tjsp-eproc',
  "operation" TEXT NOT NULL DEFAULT 'process.lookup',
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "progress" JSONB NOT NULL DEFAULT '{}',
  "message" TEXT,
  "error_code" TEXT,
  "started_at" TIMESTAMPTZ(3),
  "finished_at" TIMESTAMPTZ(3),
  "created_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "box_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "box_jobs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "box_jobs_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "box_jobs_runtime_id_fkey" FOREIGN KEY ("runtime_id") REFERENCES "box_lab_runtimes"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "box_jobs_org_request_key" ON "box_jobs"("organization_id", "request_key");
CREATE INDEX "box_jobs_organization_id_case_id_created_at_idx" ON "box_jobs"("organization_id", "case_id", "created_at" DESC);
CREATE INDEX "box_jobs_runtime_id_status_created_at_idx" ON "box_jobs"("runtime_id", "status", "created_at");
