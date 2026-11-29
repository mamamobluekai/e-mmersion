BEGIN;

CREATE TABLE IF NOT EXISTS student_makeup_workdays (
  id SERIAL PRIMARY KEY,
  teacher_batch_id INTEGER NOT NULL REFERENCES teacher_batches(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  workdays DATE[] NOT NULL CHECK (cardinality(workdays) > 0),
  hours_remaining NUMERIC(6,2) NOT NULL CHECK (hours_remaining > 0),
  reason TEXT NOT NULL,
  scheduled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_student_makeup_workdays
  ON student_makeup_workdays (teacher_batch_id, student_id);
ALTER TABLE student_makeup_workdays ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION scheduled_makeup_dates(batch INTEGER, student INTEGER DEFAULT NULL)
RETURNS DATE[] LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(DISTINCT day ORDER BY day), ARRAY[]::date[])
  FROM student_makeup_workdays req CROSS JOIN LATERAL unnest(req.workdays) AS dates(day)
  WHERE req.teacher_batch_id = batch AND (student IS NULL OR req.student_id = student);
$$;

CREATE OR REPLACE FUNCTION enforce_deployment_attendance_day() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM deployment_requests dr WHERE dr.teacher_batch_id = NEW.teacher_batch_id AND dr.workflow_version = 2)
     AND NOT EXISTS (
       SELECT 1 FROM deployment_requests dr
       JOIN teacher_batch_students tbs ON tbs.teacher_batch_id = dr.teacher_batch_id AND tbs.student_id = NEW.student_id
       WHERE dr.teacher_batch_id = NEW.teacher_batch_id AND dr.workflow_version = 2
         AND ((dr.confirmed_schedule->'dates') ? NEW.date::text
           OR NEW.date = ANY(scheduled_makeup_dates(NEW.teacher_batch_id, NEW.student_id)))
         AND (tbs.deployment_started_on IS NULL OR NEW.date >= tbs.deployment_started_on)
         AND (tbs.deployment_ended_on IS NULL OR NEW.date < tbs.deployment_ended_on)
     ) THEN
    RAISE EXCEPTION 'Attendance must belong to an agreed workday for this student' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
