-- Run on the same demo database as seed_evaluation_test_students.sql.
-- Only accounts matching the fixture marker, demo student number, and email are deleted.
-- This script can be run again safely. Database rows for the demo are removed.
-- External files manually uploaded during a demo are managed by the app's file storage.

BEGIN;

DO $cleanup$
DECLARE
  fixture_key constant uuid := 'a9214d14-9968-4d26-acc1-45ccc5044e7c';
  fixture_marker constant text := 'wims-evaluation-fixture-v2';
  fixture_period_name constant text := 'Evaluation Demo [a9214d14]';
  fixture_batch_label constant text := 'Evaluation Demo - Five Students';
  fixture record;
  demo_user_ids integer[];
  demo_student_ids integer[];
  demo_emails text[];
  deleted_students integer;
BEGIN
  PERFORM set_config('search_path', 'public, pg_catalog', true);
  PERFORM pg_advisory_xact_lock(75609143);

  WITH verified_accounts AS (
    SELECT u.id AS user_id, s.id AS student_id, lower(u.email) AS email
    FROM users u
    JOIN students s ON s.user_id = u.id
    JOIN (VALUES
      ('2026-001', 'alex.reyes@example.com'),
      ('2026-002', 'mark.santos@example.com'),
      ('2026-003', 'sophia.cruz@example.com'),
      ('2026-004', 'daniel.garcia@example.com'),
      ('2026-005', 'isabella.mendoza@example.com')
    ) AS sample(student_number, email) ON s.student_number IN (sample.student_number, 'EVAL-' || sample.student_number)
      AND sample.email = lower(u.email)
    WHERE u.role = 'student' AND s.academic_notes = fixture_marker
    FOR UPDATE OF u, s
  )
  SELECT COALESCE(array_agg(user_id), ARRAY[]::integer[]),
         COALESCE(array_agg(student_id), ARRAY[]::integer[]),
         COALESCE(array_agg(email), ARRAY[]::text[])
  INTO demo_user_ids, demo_student_ids, demo_emails
  FROM verified_accounts;

  IF EXISTS (SELECT 1 FROM students s WHERE s.academic_notes = fixture_marker AND s.id <> ALL(demo_student_ids)) THEN
    RAISE EXCEPTION 'A marked demo student has a changed login or student number. Review the identity before deleting.';
  END IF;

  -- Rows without a cascading reference to the student account.
  DELETE FROM teacher_finished_student_records WHERE student_id = ANY(demo_student_ids);
  DELETE FROM coordinator_student_archive WHERE student_id = ANY(demo_student_ids);
  DELETE FROM student_account_reports WHERE student_user_id = ANY(demo_user_ids);
  DELETE FROM submission_logs WHERE actor_id = ANY(demo_user_ids);
  DELETE FROM login_attempts WHERE lower(email) = ANY(demo_emails);

  -- Cascades cover requirements, placements, attendance, documentation, sessions,
  -- grades, appeals, and evaluation notifications owned by these demo students.
  DELETE FROM users WHERE id = ANY(demo_user_ids);
  GET DIAGNOSTICS deleted_students = ROW_COUNT;
  RAISE NOTICE 'Removed % evaluation demo student account(s).', deleted_students;

  SELECT dr.id AS request_id, tb.id AS teacher_batch_id
  INTO fixture
  FROM deployment_requests dr
  JOIN teacher_batches tb ON tb.id = dr.teacher_batch_id AND tb.batch_label = fixture_batch_label
  WHERE dr.workflow_version = 2 AND dr.creation_key = fixture_key AND dr.notes = fixture_marker
  FOR UPDATE OF dr, tb;

  IF FOUND THEN
    -- Preserve a demo batch if anyone later associated other students with it.
    IF EXISTS (SELECT 1 FROM teacher_batch_students WHERE teacher_batch_id = fixture.teacher_batch_id)
      OR EXISTS (SELECT 1 FROM partner_student_assignments WHERE deployment_request_id = fixture.request_id)
      OR EXISTS (SELECT 1 FROM student_attendance WHERE teacher_batch_id = fixture.teacher_batch_id)
      OR EXISTS (SELECT 1 FROM student_daily_documentation WHERE teacher_batch_id = fixture.teacher_batch_id)
      OR EXISTS (SELECT 1 FROM student_evaluations WHERE batch_id = fixture.teacher_batch_id)
      OR EXISTS (SELECT 1 FROM student_reassignment_requests
                 WHERE fixture.request_id IN (from_deployment_request_id, to_deployment_request_id))
      OR EXISTS (SELECT 1 FROM deployment_requests
                 WHERE teacher_batch_id = fixture.teacher_batch_id AND id <> fixture.request_id) THEN
      RAISE NOTICE 'Demo student accounts removed. The batch contains other activity and was preserved.';
    ELSE
      DELETE FROM deployment_requests WHERE id = fixture.request_id;
      DELETE FROM teacher_batches WHERE id = fixture.teacher_batch_id;
    END IF;
  END IF;

  DELETE FROM coordinator_batch_archive archive
  USING coordinator_deployment_batches batch
  WHERE batch.creation_key = fixture_key AND archive.batch_id = batch.id
    AND NOT EXISTS (SELECT 1 FROM deployment_requests WHERE coordinator_batch_id = batch.id);

  DELETE FROM coordinator_deployment_batches batch
  WHERE batch.creation_key = fixture_key
    AND NOT EXISTS (SELECT 1 FROM deployment_requests WHERE coordinator_batch_id = batch.id);

  DELETE FROM immersion_periods period
  WHERE period.period_name = fixture_period_name AND NOT period.is_active
    AND NOT EXISTS (SELECT 1 FROM users WHERE immersion_period_id = period.id)
    AND NOT EXISTS (SELECT 1 FROM teacher_batches WHERE immersion_period_id = period.id)
    AND NOT EXISTS (SELECT 1 FROM deployment_requests WHERE immersion_period_id = period.id)
    AND NOT EXISTS (SELECT 1 FROM student_requirement_submissions WHERE immersion_period_id = period.id)
    AND NOT EXISTS (SELECT 1 FROM archive_periods WHERE immersion_period_id = period.id);
END;
$cleanup$;

COMMIT;
