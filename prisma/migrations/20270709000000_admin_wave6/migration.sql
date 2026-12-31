CREATE TABLE "com_objections" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "objection" TEXT NOT NULL,
  "answer" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
