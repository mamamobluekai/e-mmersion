BEGIN;

ALTER TABLE student_daily_documentation
  DROP CONSTRAINT IF EXISTS student_daily_documentation_file_id_fkey,
  ADD CONSTRAINT student_daily_documentation_file_id_fkey
    FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE NO ACTION
    DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX IF NOT EXISTS idx_daily_documentation_file
  ON student_daily_documentation (file_id) WHERE file_id IS NOT NULL;

COMMIT;
