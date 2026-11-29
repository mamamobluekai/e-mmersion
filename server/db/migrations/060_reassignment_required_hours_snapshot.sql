BEGIN;

-- Some databases applied migration 059 before it included this column.
ALTER TABLE student_reassignment_requests
  ADD COLUMN IF NOT EXISTS required_hours_at_transfer NUMERIC(6,2);

COMMIT;
