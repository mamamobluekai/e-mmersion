ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_archived_at timestamptz;

DO $$
BEGIN
  ALTER TABLE users ADD CONSTRAINT users_admin_archive_requires_inactive_status
    CHECK (admin_archived_at IS NULL OR status IS NOT DISTINCT FROM 'disapproved');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS users_admin_archived_at_idx
  ON users (admin_archived_at DESC, id DESC) WHERE admin_archived_at IS NOT NULL;
