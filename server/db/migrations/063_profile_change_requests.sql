BEGIN;
CREATE TABLE IF NOT EXISTS profile_change_requests (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  field text NOT NULL CHECK (field IN ('name', 'email', 'phone')),
  current_value jsonb NOT NULL,
  requested_value jsonb NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied')),
  review_note text,
  reviewed_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS profile_change_requests_pending_field
ON profile_change_requests(user_id, field) WHERE status = 'pending';
ALTER TABLE profile_change_requests ENABLE ROW LEVEL SECURITY;
COMMIT;
