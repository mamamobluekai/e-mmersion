BEGIN;

CREATE TABLE IF NOT EXISTS coordinator_student_archive (
  coordinator_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id integer NOT NULL,
  period_id integer NOT NULL,
  submission_id integer NOT NULL,
  submission_version text,
  snapshot jsonb NOT NULL,
  archived_at timestamptz,
  PRIMARY KEY (coordinator_id, student_id, period_id)
);

CREATE TABLE IF NOT EXISTS coordinator_batch_archive (
  coordinator_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  batch_id integer NOT NULL,
  period_id integer NOT NULL,
  snapshot jsonb NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (coordinator_id, batch_id, period_id)
);

CREATE TABLE IF NOT EXISTS coordinator_batch_archive_students (
  coordinator_id integer NOT NULL,
  batch_id integer NOT NULL,
  period_id integer NOT NULL,
  student_id integer NOT NULL,
  PRIMARY KEY (coordinator_id, batch_id, period_id, student_id),
  FOREIGN KEY (coordinator_id, batch_id, period_id)
    REFERENCES coordinator_batch_archive ON DELETE CASCADE,
  FOREIGN KEY (coordinator_id, student_id, period_id)
    REFERENCES coordinator_student_archive ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS coordinator_batch_archive_students_record_idx
  ON coordinator_batch_archive_students (coordinator_id, student_id, period_id);

ALTER TABLE coordinator_student_archive ENABLE ROW LEVEL SECURITY;
ALTER TABLE coordinator_batch_archive ENABLE ROW LEVEL SECURITY;
ALTER TABLE coordinator_batch_archive_students ENABLE ROW LEVEL SECURITY;

COMMIT;
