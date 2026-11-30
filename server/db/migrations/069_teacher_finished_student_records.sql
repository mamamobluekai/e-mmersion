BEGIN;

CREATE TABLE IF NOT EXISTS teacher_finished_student_records (
  teacher_user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id integer NOT NULL,
  immersion_period_id integer NOT NULL,
  submission_id integer NOT NULL,
  submission_version text,
  record_snapshot jsonb NOT NULL,
  archived_at timestamptz,
  restored_at timestamptz,
  PRIMARY KEY (teacher_user_id, student_id, immersion_period_id)
);

ALTER TABLE teacher_finished_student_records ENABLE ROW LEVEL SECURITY;

COMMIT;
