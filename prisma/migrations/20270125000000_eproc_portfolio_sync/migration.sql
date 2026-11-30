ALTER TABLE robot_jobs DROP CONSTRAINT robot_jobs_kind_check;
ALTER TABLE robot_jobs ADD CONSTRAINT robot_jobs_kind_check
  CHECK (kind IN ('LOGIN_TEST', 'SYNC_NOTICES', 'SYNC_PORTFOLIO'));

ALTER TABLE portal_accesses DROP CONSTRAINT portal_accesses_status_check;
ALTER TABLE portal_accesses ADD CONSTRAINT portal_accesses_status_check
  CHECK (status IN ('PENDING', 'CONNECTING', 'CONNECTED', 'SYNCING', 'NEEDS_ACTION', 'ERROR'));
