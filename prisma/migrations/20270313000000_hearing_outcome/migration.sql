-- Resultado da audiência, registrado por uma pessoa depois que ela passa.
CREATE TYPE "HearingOutcome" AS ENUM ('HELD', 'POSTPONED', 'SETTLED');
ALTER TABLE "agenda_events"
  ADD COLUMN "outcome" "HearingOutcome",
  ADD COLUMN "outcome_note" text,
  ADD COLUMN "outcome_at" timestamptz(3),
  ADD COLUMN "outcome_by_id" uuid;
