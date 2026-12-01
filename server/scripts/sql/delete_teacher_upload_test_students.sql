-- Run on the same demo database as seed_teacher_upload_test_students.sql.
-- Deletion requires the exact fixture marker, student number, and login email.
-- Requirement records and sessions follow the app's existing database cascades.
-- Use the app to remove any uploaded Cloudinary files first if storage cleanup is needed.

DO $cleanup$
DECLARE
  fixture_marker constant text := 'wims-teacher-upload-fixture-202612-v1';
  demo_user_ids integer[];
  demo_student_ids integer[];
  demo_emails text[];
  deleted_students integer;
BEGIN
  PERFORM set_config('search_path', 'public, pg_catalog', true);
  PERFORM pg_advisory_xact_lock(75609144);

  WITH verified AS (
    SELECT u.id AS user_id, s.id AS student_id, lower(u.email) AS email
    FROM students s
    JOIN users u ON u.id = s.user_id
    JOIN (VALUES
      ('DEMO-UP-001', 'iris.navarro.wim-demo@example.com'),
      ('DEMO-UP-002', 'liam.villanueva.wim-demo@example.com'),
      ('DEMO-UP-003', 'maya.ramos.wim-demo@example.com'),
      ('DEMO-UP-004', 'noah.castillo.wim-demo@example.com'),
      ('DEMO-UP-005', 'elena.bautista.wim-demo@example.com'),
      ('DEMO-UP-006', 'ethan.flores.wim-demo@example.com'),
      ('DEMO-UP-007', 'nina.aquino.wim-demo@example.com'),
      ('DEMO-UP-008', 'leo.domingo.wim-demo@example.com'),
      ('DEMO-UP-009', 'mia.fernandez.wim-demo@example.com'),
      ('DEMO-UP-010', 'lucas.mendoza.wim-demo@example.com')
    ) AS sample(student_number, email) ON sample.student_number = s.student_number AND sample.email = lower(u.email)
    WHERE u.role = 'student' AND s.academic_notes = fixture_marker
    FOR UPDATE OF u, s
  )
  SELECT COALESCE(array_agg(user_id), ARRAY[]::integer[]),
         COALESCE(array_agg(student_id), ARRAY[]::integer[]),
         COALESCE(array_agg(email), ARRAY[]::text[])
  INTO demo_user_ids, demo_student_ids, demo_emails FROM verified;

  IF EXISTS (SELECT 1 FROM students s WHERE s.academic_notes = fixture_marker AND s.id <> ALL(demo_student_ids)) THEN
    RAISE EXCEPTION 'A marked demo student has a changed login or student number. Review the identity before deleting.';
  END IF;

  -- Owned rows without a cascading reference to the student account.
  DELETE FROM teacher_finished_student_records WHERE student_id = ANY(demo_student_ids);
  DELETE FROM coordinator_student_archive WHERE student_id = ANY(demo_student_ids);
  DELETE FROM student_account_reports WHERE student_user_id = ANY(demo_user_ids);
  DELETE FROM submission_logs WHERE actor_id = ANY(demo_user_ids);
  DELETE FROM login_attempts WHERE lower(email) = ANY(demo_emails);

  DELETE FROM users WHERE id = ANY(demo_user_ids);
  GET DIAGNOSTICS deleted_students = ROW_COUNT;
  RAISE NOTICE 'Removed % teacher upload demo student account(s).', deleted_students;
END;
$cleanup$;
