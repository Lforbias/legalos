-- Keep the database limit aligned with the public API scope catalog.
ALTER TABLE "api_keys"
  DROP CONSTRAINT "api_keys_scopes_chk";

ALTER TABLE "api_keys"
  ADD CONSTRAINT "api_keys_scopes_chk"
  CHECK (cardinality("scopes") BETWEEN 1 AND 20);
