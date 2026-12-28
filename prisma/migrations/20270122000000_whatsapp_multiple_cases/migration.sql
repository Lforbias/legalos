CREATE TABLE IF NOT EXISTS "whatsapp_conversation_cases" (
    "organization_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "whatsapp_conversation_cases_pkey" PRIMARY KEY ("conversation_id", "case_id"),
    CONSTRAINT "whatsapp_conversation_cases_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "whatsapp_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "whatsapp_conversation_cases_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "whatsapp_conversation_cases_organization_id_case_id_idx" ON "whatsapp_conversation_cases"("organization_id", "case_id");
CREATE INDEX IF NOT EXISTS "whatsapp_conversation_cases_organization_id_conversation_id_idx" ON "whatsapp_conversation_cases"("organization_id", "conversation_id");

-- Preserve existing single-process links as the initial item in the new multi-process relation.
INSERT INTO "whatsapp_conversation_cases" ("organization_id", "conversation_id", "case_id")
SELECT "organization_id", "id", "case_id"
FROM "whatsapp_conversations"
WHERE "case_id" IS NOT NULL
ON CONFLICT ("conversation_id", "case_id") DO NOTHING;
