-- e-SAJ (TJSP): acesso ligado com o certificado da credencial única do PJe.
ALTER TABLE portal_accesses
  DROP CONSTRAINT portal_accesses_system_check;

ALTER TABLE portal_accesses
  ADD CONSTRAINT portal_accesses_system_check
  CHECK (system IN ('pje', 'eproc-portal', 'esaj'));
