-- Run against the demo database used by your local app. Requires migration 056.
-- The ten fictional email addresses below sign in with Password12345.
-- Local development uses the existing LOGIN_OTP_TEST_ACCOUNTS allowlist for these
-- addresses. Reserved example.com addresses avoid sending mail to real people.
-- Use delete_teacher_upload_test_students.sql to remove this batch.

DO $seed$
DECLARE
  -- Set an approved teacher's exact email to select a particular uploader.
  target_teacher_email text := NULL;
  fixture_marker constant text := 'wims-teacher-upload-fixture-202612-v1';
  password_hash constant text := '$2b$12$DZFA1GEUUuie6itfBQLr/.42P.WrDQ76osE9aj1q0U5zTsEDjhqka';
  teacher record;
  student record;
  account_id integer;
BEGIN
  PERFORM set_config('search_path', 'public, pg_catalog', true);
  PERFORM pg_advisory_xact_lock(75609144);

  IF EXISTS (SELECT 1 FROM students WHERE academic_notes = fixture_marker) THEN
    RAISE EXCEPTION 'The teacher upload demo already exists. Run its matching cleanup before seeding again.';
  END IF;

  SELECT u.id AS user_id, u.email,
         COALESCE(NULLIF(btrim(t.school), ''), 'Marinduque National High School') AS school,
         COALESCE(
           (SELECT p.id FROM immersion_periods p WHERE p.id = u.immersion_period_id AND p.is_active),
           (SELECT min(p.id) FROM immersion_periods p WHERE p.is_active
             AND (now() AT TIME ZONE 'Asia/Manila')::date BETWEEN p.start_date AND p.end_date
             HAVING count(*) = 1)
         ) AS period_id
  INTO teacher
  FROM teachers t JOIN users u ON u.id = t.user_id
  WHERE u.role = 'teacher' AND lower(u.status) IN ('active', 'approved')
    AND (target_teacher_email IS NULL OR lower(u.email) = lower(btrim(target_teacher_email)))
  ORDER BY t.id
  LIMIT 1
  FOR SHARE OF t, u;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'An active or approved teacher is required. Check target_teacher_email in this script.';
  END IF;

  FOR student IN SELECT * FROM (VALUES
    ('DEMO-UP-001', 'Iris', 'Luna', 'Navarro', 'iris.navarro.wim-demo@example.com', '12-A', 'STEM', '09000004001', 'Female'),
    ('DEMO-UP-002', 'Liam', 'Jose', 'Villanueva', 'liam.villanueva.wim-demo@example.com', '12-A', 'ABM', '09000004002', 'Male'),
    ('DEMO-UP-003', 'Maya', 'Isabel', 'Ramos', 'maya.ramos.wim-demo@example.com', '12-B', 'HUMSS', '09000004003', 'Female'),
    ('DEMO-UP-004', 'Noah', 'Miguel', 'Castillo', 'noah.castillo.wim-demo@example.com', '12-B', 'TVL-ICT', '09000004004', 'Male'),
    ('DEMO-UP-005', 'Elena', 'Sofia', 'Bautista', 'elena.bautista.wim-demo@example.com', '12-C', 'STEM', '09000004005', 'Female'),
    ('DEMO-UP-006', 'Ethan', 'Luis', 'Flores', 'ethan.flores.wim-demo@example.com', '12-C', 'ABM', '09000004006', 'Male'),
    ('DEMO-UP-007', 'Nina', 'Grace', 'Aquino', 'nina.aquino.wim-demo@example.com', '12-D', 'HUMSS', '09000004007', 'Female'),
    ('DEMO-UP-008', 'Leo', 'Gabriel', 'Domingo', 'leo.domingo.wim-demo@example.com', '12-D', 'TVL-ICT', '09000004008', 'Male'),
    ('DEMO-UP-009', 'Mia', 'Celeste', 'Fernandez', 'mia.fernandez.wim-demo@example.com', '12-E', 'STEM', '09000004009', 'Female'),
    ('DEMO-UP-010', 'Lucas', 'Rafael', 'Mendoza', 'lucas.mendoza.wim-demo@example.com', '12-E', 'ABM', '09000004010', 'Male')
  ) AS samples(student_number, first_name, middle_name, last_name, email, section, strand, contact, gender)
  ORDER BY student_number LOOP
    IF EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = student.email)
      OR EXISTS (SELECT 1 FROM students s WHERE s.student_number = student.student_number) THEN
      RAISE EXCEPTION 'Demo email or student number already exists (%). The entire seed was rolled back.', student.email;
    END IF;

    -- Same account status as a teacher upload after successful activation.
    INSERT INTO users (email, password, role, phone, status, immersion_period_id,
                       terms_accepted, terms_accepted_at, new_login_email_alerts)
    VALUES (student.email, password_hash, 'student', student.contact, 'active', teacher.period_id,
            true, now(), false)
    RETURNING id INTO account_id;

    INSERT INTO students (user_id, student_number, first_name, middle_name, last_name, email, section,
                           track_strand, contact_number, gender, grade_level, school,
                           intake_teacher_id, uploaded_by_teacher_id, academic_notes)
    VALUES (account_id, student.student_number, student.first_name, student.middle_name, student.last_name,
            student.email, student.section, student.strand, student.contact, student.gender, 'Grade 12',
            teacher.school, teacher.user_id, teacher.user_id, fixture_marker);
  END LOOP;

  RAISE NOTICE 'Created 10 activated demo students uploaded by %.', teacher.email;
END;
$seed$;

SELECT s.student_number, s.first_name, s.last_name, u.email AS student_login,
       u.status, teacher.email AS uploaded_by_teacher, s.track_strand, s.section
FROM public.students s
JOIN public.users u ON u.id = s.user_id
JOIN public.users teacher ON teacher.id = s.uploaded_by_teacher_id
WHERE s.academic_notes = 'wims-teacher-upload-fixture-202612-v1'
ORDER BY s.student_number;
