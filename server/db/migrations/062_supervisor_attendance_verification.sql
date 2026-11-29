BEGIN;

ALTER TABLE student_attendance
  ADD COLUMN IF NOT EXISTS supervisor_verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS supervisor_verified_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION reset_supervisor_attendance_verification() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.student_id, NEW.teacher_batch_id, NEW.date, NEW.status, NEW.check_in_time,
         NEW.check_out_time, NEW.appeal_time_in_id, NEW.appeal_time_out_id)
     IS DISTINCT FROM ROW(OLD.student_id, OLD.teacher_batch_id, OLD.date, OLD.status, OLD.check_in_time,
                          OLD.check_out_time, OLD.appeal_time_in_id, OLD.appeal_time_out_id) THEN
    NEW.supervisor_verified_by := NULL;
    NEW.supervisor_verified_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS reset_supervisor_attendance_verification ON student_attendance;
CREATE TRIGGER reset_supervisor_attendance_verification BEFORE UPDATE ON student_attendance
FOR EACH ROW EXECUTE FUNCTION reset_supervisor_attendance_verification();

COMMIT;
