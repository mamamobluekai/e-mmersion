BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'student_requirement_submissions' AND column_name = 'immersion_period_id'
  ) THEN
    ALTER TABLE student_requirement_submissions
      ADD COLUMN immersion_period_id integer REFERENCES immersion_periods(id);

    -- Prefer the original period captured by a teacher if the student has since
    -- moved to another period. Existing submissions otherwise follow their account.
    UPDATE student_requirement_submissions submission
    SET immersion_period_id = COALESCE(
      (SELECT period.id FROM teacher_finished_student_records finished
       JOIN immersion_periods period ON period.id = finished.immersion_period_id
       WHERE finished.submission_id = submission.id
       ORDER BY period.start_date, period.id LIMIT 1),
      account.immersion_period_id
    )
    FROM users account WHERE account.id = submission.user_id;
  END IF;
END;
$$;

ALTER TABLE student_requirement_submissions
  DROP CONSTRAINT IF EXISTS student_requirement_submissions_student_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_requirement_submissions_student_period
  ON student_requirement_submissions (student_id, immersion_period_id) NULLS NOT DISTINCT;

CREATE OR REPLACE FUNCTION assign_requirement_submission_period()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.immersion_period_id IS NULL THEN
    SELECT immersion_period_id INTO NEW.immersion_period_id FROM users WHERE id = NEW.user_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS requirement_submission_period ON student_requirement_submissions;
CREATE TRIGGER requirement_submission_period BEFORE INSERT ON student_requirement_submissions
  FOR EACH ROW EXECUTE FUNCTION assign_requirement_submission_period();

COMMIT;
