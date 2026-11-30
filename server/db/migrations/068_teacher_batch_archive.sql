BEGIN;

CREATE TABLE IF NOT EXISTS teacher_batch_archive_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  teacher_user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  batch_key text NOT NULL,
  action text NOT NULL CHECK (action IN ('archive', 'restore', 'reopen')),
  actor_id integer REFERENCES users(id) ON DELETE SET NULL,
  batch_snapshot jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_teacher_batch_archive_latest
  ON teacher_batch_archive_events (teacher_user_id, batch_key, id DESC);

ALTER TABLE teacher_batch_archive_events ENABLE ROW LEVEL SECURITY;

COMMIT;
