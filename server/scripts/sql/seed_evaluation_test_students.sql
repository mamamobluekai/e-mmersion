-- Run in a demo PostgreSQL/Supabase database with the current app migrations applied.
-- On a fresh database, open the app's Requirements page once to initialize its review tables.
-- All five student logins use Password12345. The example.com addresses are fictional.
-- An in-use sample student number receives an EVAL- prefix in the demo.
-- For local demo logins, use the app's existing password-only test mode in server/.env:
-- NODE_ENV=development
-- LOGIN_OTP_TEST_ACCOUNTS=alex.reyes@example.com,mark.santos@example.com,sophia.cruz@example.com,daniel.garcia@example.com,isabella.mendoza@example.com
-- Keep any existing approved test addresses in that list as needed. Restart the local
-- backend and use its loopback URL. The supervisor signs in with their usual account.
-- Use the supervisor and batch returned at the end to find the five ungraded students.
-- To reset the demo, run delete_evaluation_test_students.sql first.

BEGIN;

DO $seed$
DECLARE
  -- Use the numeric part of a WI request or specify staff emails to select the demo team.
  target_request_id integer := NULL;
  target_supervisor_email text := NULL;
  target_teacher_email text := NULL;
  fixture_marker constant text := 'wims-evaluation-fixture-v2';
  fixture_key constant uuid := 'a9214d14-9968-4d26-acc1-45ccc5044e7c';
  fixture_period_name constant text := 'Evaluation Demo [a9214d14]';
  fixture_batch_label constant text := 'Evaluation Demo - Five Students';
  bcrypt_password constant text := '$2b$12$DZFA1GEUUuie6itfBQLr/.42P.WrDQ76osE9aj1q0U5zTsEDjhqka';
  today constant date := (now() AT TIME ZONE 'Asia/Manila')::date;
  placement record;
  fixture record;
  demo_student_number text;
  period_id integer;
  workdays date[];
  schedule jsonb;
  proposal_data jsonb;
  coordinator_batch integer;
  teacher_batch integer;
  request_id integer;
  new_user_id integer;
  new_student_id integer;
  submission_id integer;
BEGIN
  PERFORM set_config('search_path', 'public, pg_catalog', true);
  PERFORM set_config('TimeZone', 'Asia/Manila', true);
  PERFORM pg_advisory_xact_lock(75609143);

  IF to_regclass('public.student_requirement_statuses') IS NULL THEN
    RAISE EXCEPTION 'Open the app Requirements page to initialize its review tables before seeding.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM document_types WHERE is_active IS DISTINCT FROM false) THEN
    RAISE EXCEPTION 'No active requirements. Open the app Requirements page to initialize them before seeding.';
  END IF;

  IF EXISTS (SELECT 1 FROM deployment_requests WHERE creation_key = fixture_key)
    OR EXISTS (SELECT 1 FROM coordinator_deployment_batches WHERE creation_key = fixture_key)
    OR EXISTS (SELECT 1 FROM students WHERE academic_notes = fixture_marker)
    OR EXISTS (SELECT 1 FROM immersion_periods WHERE period_name = fixture_period_name) THEN
    RAISE EXCEPTION 'The evaluation demo already exists. Run the matching cleanup script before seeding again.';
  END IF;

  WITH affiliations AS (
    SELECT institution_id AS partner_id, supervisor_user_id AS supervisor_id
    FROM partner_institution_supervisor_history WHERE ended_at IS NULL
    UNION
    SELECT institution_id, supervisor_user_id FROM partner_deployment_supervisors
    UNION
    SELECT partner_institution_id, supervisor_id FROM deployment_requests
    WHERE workflow_version = 2 AND status NOT IN ('cancelled', 'rejected')
  )
  SELECT pi.id AS partner_id, sv_user.id AS supervisor_id, sv_user.email AS supervisor_email,
         coordinator.id AS coordinator_profile_id, coordinator.user_id AS coordinator_id,
         teacher.id AS teacher_id, teacher.user_id AS teacher_user_id, related.immersion_period_id
  INTO placement
  FROM affiliations a
  JOIN partner_institutions pi ON pi.id = a.partner_id AND pi.is_active
  JOIN supervisors sv ON sv.user_id = a.supervisor_id
  JOIN users sv_user ON sv_user.id = sv.user_id AND sv_user.role = 'supervisor'
    AND lower(sv_user.status) IN ('approved', 'active')
  LEFT JOIN LATERAL (
    SELECT dr.id, dr.coordinator_id, dr.teacher_id, dr.immersion_period_id
    FROM deployment_requests dr
    WHERE dr.workflow_version = 2 AND dr.status NOT IN ('cancelled', 'rejected')
      AND dr.partner_institution_id = pi.id AND dr.supervisor_id = sv_user.id
      AND (target_request_id IS NULL OR dr.id = target_request_id)
    ORDER BY dr.id DESC LIMIT 1
  ) related ON true
  CROSS JOIN LATERAL (
    SELECT c.id, c.user_id FROM coordinators c JOIN users u ON u.id = c.user_id
    WHERE u.role = 'coordinator' AND lower(u.status) IN ('approved', 'active')
    ORDER BY (c.user_id = related.coordinator_id) DESC NULLS LAST, c.id LIMIT 1
  ) coordinator
  CROSS JOIN LATERAL (
    SELECT t.id, t.user_id FROM teachers t JOIN users u ON u.id = t.user_id
    WHERE u.role = 'teacher' AND lower(u.status) IN ('approved', 'active')
      AND (target_teacher_email IS NULL OR lower(u.email) = lower(btrim(target_teacher_email)))
    ORDER BY (t.id = related.teacher_id) DESC NULLS LAST, t.id LIMIT 1
  ) teacher
  WHERE (target_request_id IS NULL OR related.id IS NOT NULL)
    AND (target_supervisor_email IS NULL OR lower(sv_user.email) = lower(btrim(target_supervisor_email)))
  ORDER BY related.id DESC NULLS LAST, pi.id, sv_user.id
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No matching active partner and approved supervisor, teacher, and coordinator. Check affiliations or the demo selection variables.';
  END IF;

  -- Use a real active period when it contains ten past workdays. Otherwise the
  -- demo gets its own period, without changing the school's active period.
  SELECT ip.id, days.workdays INTO period_id, workdays
  FROM immersion_periods ip
  CROSS JOIN LATERAL (
    SELECT array_agg(workday ORDER BY workday) AS workdays FROM (
      SELECT today - offsets.n AS workday
      FROM generate_series(1, 60) AS offsets(n)
      WHERE today - offsets.n BETWEEN ip.start_date AND ip.end_date
        AND extract(isodow FROM today - offsets.n) BETWEEN 1 AND 5
        AND NOT EXISTS (SELECT 1 FROM ph_holidays h WHERE h.holiday_date = today - offsets.n)
      ORDER BY offsets.n LIMIT 10
    ) selected
  ) days
  WHERE ip.is_active AND cardinality(days.workdays) = 10
  ORDER BY (ip.id = placement.immersion_period_id) DESC NULLS LAST, ip.start_date DESC, ip.id DESC
  LIMIT 1;

  IF period_id IS NULL THEN
    SELECT array_agg(workday ORDER BY workday) INTO workdays FROM (
      SELECT today - offsets.n AS workday FROM generate_series(1, 60) AS offsets(n)
      WHERE extract(isodow FROM today - offsets.n) BETWEEN 1 AND 5
        AND NOT EXISTS (SELECT 1 FROM ph_holidays h WHERE h.holiday_date = today - offsets.n)
      ORDER BY offsets.n LIMIT 10
    ) selected;
    IF cardinality(workdays) IS DISTINCT FROM 10 THEN
      RAISE EXCEPTION 'Could not find ten past weekdays outside the holiday calendar.';
    END IF;
    INSERT INTO immersion_periods (period_name, academic_year, semester, start_date, end_date,
                                  required_hours, status, is_active, created_by)
    VALUES (fixture_period_name, extract(year FROM today)::int::text, 'Evaluation demo',
            workdays[1], workdays[10], 80, 'completed', false, placement.coordinator_id)
    RETURNING id INTO period_id;
  END IF;

  schedule := jsonb_build_object(
    'start', workdays[1], 'end', workdays[10], 'dates', workdays,
    'required_hours', 80, 'daily_hours', 8, 'capacity', 5, 'strands', ARRAY['STEM', 'ABM', 'HUMSS', 'TVL-ICT'],
    'windows', jsonb_build_object('time_in_open', '08:00', 'time_in_close', '08:30',
                                  'time_out_open', '16:00', 'time_out_close', '16:30'));
  proposal_data := schedule || jsonb_build_object('teacher_ids', ARRAY[placement.teacher_id]);

  -- Use the same coordinator lock as the application's batch creation.
  PERFORM 1 FROM coordinators WHERE id = placement.coordinator_profile_id FOR UPDATE;
  INSERT INTO coordinator_deployment_batches (coordinator_id, batch_number, creation_key)
  SELECT placement.coordinator_id, COALESCE(max(batch_number), 0) + 1, fixture_key
  FROM coordinator_deployment_batches WHERE coordinator_id = placement.coordinator_id
  RETURNING id INTO coordinator_batch;

  INSERT INTO teacher_batches (coordinator_id, teacher_id, batch_label, max_students,
                              supervisor_id, immersion_period_id, partner_institution_id)
  VALUES (placement.coordinator_profile_id, placement.teacher_id, fixture_batch_label, 5,
          placement.supervisor_id, period_id, placement.partner_id)
  RETURNING id INTO teacher_batch;

  INSERT INTO deployment_requests (coordinator_id, supervisor_id, batch_label, num_students, direction,
      status, workflow_version, partner_institution_id, teacher_id, immersion_period_id, teacher_batch_id,
      coordinator_batch_id, creation_key, notes, proposal, original_proposal, confirmed_schedule, agreement, responded_at)
  VALUES (placement.coordinator_id, placement.supervisor_id, fixture_batch_label, 5, 'coordinator_to_supervisor',
          'approved', 2, placement.partner_id, placement.teacher_id, period_id, teacher_batch,
          coordinator_batch, fixture_key, fixture_marker, proposal_data, proposal_data, schedule,
          jsonb_build_object('notes', 'Synthetic schedule for the evaluation demo'), now())
  RETURNING id INTO request_id;

  INSERT INTO partner_deployment_teachers (deployment_request_id, teacher_id)
  VALUES (request_id, placement.teacher_id);

  INSERT INTO attendance_config (teacher_batch_id, time_in_open, time_in_close, time_out_open, time_out_close, timezone)
  VALUES (teacher_batch, '08:00', '08:30', '16:00', '16:30', 'Asia/Manila');

  INSERT INTO work_immersion_schedules
    (teacher_batch_id, supervisor_id, duration_type, duration_value, start_date, end_date, created_by)
  VALUES (teacher_batch, placement.supervisor_id, 'days', 10, workdays[1], workdays[10], placement.coordinator_id);

  FOR fixture IN SELECT * FROM (VALUES
    ('2026-001', 'Alex', 'Jordan', 'Reyes', 'alex.reyes@example.com', '12-A', 'STEM', '09123456789', 'Female'),
    ('2026-002', 'Mark', 'Anthony', 'Santos', 'mark.santos@example.com', '12-A', 'ABM', '09234567890', 'Male'),
    ('2026-003', 'Sophia', 'Marie', 'Cruz', 'sophia.cruz@example.com', '12-B', 'HUMSS', '09345678901', 'Female'),
    ('2026-004', 'Daniel', 'James', 'Garcia', 'daniel.garcia@example.com', '12-B', 'TVL-ICT', '09456789012', 'Male'),
    ('2026-005', 'Isabella', 'Rose', 'Mendoza', 'isabella.mendoza@example.com', '12-C', 'STEM', '09567890123', 'Female')
  ) AS sample(student_number, first_name, middle_name, last_name, email, section, strand, contact, gender)
  ORDER BY sample.student_number LOOP
    IF EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = fixture.email) THEN
      RAISE EXCEPTION 'Sample email % is already in use. Existing accounts were left intact.', fixture.email;
    END IF;

    demo_student_number := fixture.student_number;
    IF EXISTS (SELECT 1 FROM students s WHERE s.student_number = demo_student_number) THEN
      demo_student_number := 'EVAL-' || demo_student_number;
      IF EXISTS (SELECT 1 FROM students s WHERE s.student_number = demo_student_number) THEN
        RAISE EXCEPTION 'Fallback demo student number % is already in use. Existing accounts were left intact.', demo_student_number;
      END IF;
    END IF;

    INSERT INTO users (email, password, role, status, phone, immersion_period_id,
                       terms_accepted, terms_accepted_at, new_login_email_alerts)
    VALUES (fixture.email, bcrypt_password, 'student', 'approved', fixture.contact, period_id, true, now(), false)
    RETURNING id INTO new_user_id;

    INSERT INTO students (user_id, student_number, first_name, middle_name, last_name, email,
      section, track_strand, contact_number, gender, grade_level, school, preferred_partner_institution_id,
      intake_teacher_id, uploaded_by_teacher_id, academic_notes)
    VALUES (new_user_id, demo_student_number, fixture.first_name, fixture.middle_name, fixture.last_name,
      fixture.email, fixture.section, fixture.strand, fixture.contact, fixture.gender, 'Grade 12',
      'Marinduque National High School', placement.partner_id, placement.teacher_user_id,
      placement.teacher_user_id, fixture_marker)
    RETURNING id INTO new_student_id;

    INSERT INTO student_requirement_submissions
      (student_id, user_id, immersion_period_id, status, progress, reviewed_by, submitted_at, reviewed_at)
    VALUES (new_student_id, new_user_id, period_id, 'Approved', 100, placement.teacher_user_id,
            workdays[1] - interval '2 days', workdays[1] - interval '1 day')
    RETURNING id INTO submission_id;

    INSERT INTO student_requirement_statuses (submission_id, document_type_id, status, updated_by)
    SELECT submission_id, id, 'APPROVED', placement.teacher_user_id
    FROM document_types WHERE is_active IS DISTINCT FROM false;

    INSERT INTO partner_student_assignments
      (deployment_request_id, student_id, status, submitted_by, decided_by, submitted_at, decided_at)
    VALUES (request_id, new_student_id, 'accepted', placement.coordinator_id, placement.supervisor_id,
            workdays[1] - interval '1 day', workdays[1] + time '07:30');

    INSERT INTO teacher_batch_students (teacher_batch_id, student_id, deployment_started_on)
    VALUES (teacher_batch, new_student_id, workdays[1]);

    INSERT INTO student_attendance (student_id, teacher_batch_id, date, status, check_in_time, check_out_time,
                                   supervisor_verified_by, supervisor_verified_at)
    SELECT new_student_id, teacher_batch, day, 'present', day + time '08:00', day + time '16:00',
           placement.supervisor_id, day + time '16:15'
    FROM unnest(workdays) AS calendar(day);

    INSERT INTO student_daily_documentation (student_id, teacher_batch_id, date, day_number, reasoning,
      status, teacher_score, submitted_at, graded_by, graded_at)
    SELECT new_student_id, teacher_batch, day, position::integer,
           format('Demo day %s. Practiced the assigned workplace tasks and recorded the day''s learning.', position),
           'reviewed', 95, day + time '16:15', placement.teacher_user_id, day + time '16:30'
    FROM unnest(workdays) WITH ORDINALITY AS calendar(day, position);
  END LOOP;
  RAISE NOTICE 'Seeded five evaluation demo students for supervisor % in batch % (deployment %).',
    placement.supervisor_email, fixture_batch_label, request_id;
END;
$seed$;

SELECT regexp_replace(s.student_number, '^EVAL-', '') AS requested_student_number,
       s.student_number, u.email AS student_login, pi.name AS partner_institution,
       teacher.email AS teacher_login, supervisor.email AS supervisor_login,
       dr.id AS deployment_request_id, tb.id AS teacher_batch_id, cb.batch_number, tb.batch_label,
       dr.confirmed_schedule->>'start' AS first_workday, dr.confirmed_schedule->>'end' AS last_workday
FROM public.deployment_requests dr
JOIN public.coordinator_deployment_batches cb ON cb.id = dr.coordinator_batch_id
JOIN public.teacher_batches tb ON tb.id = dr.teacher_batch_id
JOIN public.teacher_batch_students members ON members.teacher_batch_id = tb.id
JOIN public.students s ON s.id = members.student_id
JOIN public.users u ON u.id = s.user_id
JOIN public.partner_institutions pi ON pi.id = dr.partner_institution_id
JOIN public.teachers t ON t.id = tb.teacher_id
JOIN public.users teacher ON teacher.id = t.user_id
JOIN public.users supervisor ON supervisor.id = dr.supervisor_id
WHERE dr.creation_key = 'a9214d14-9968-4d26-acc1-45ccc5044e7c'
  AND s.academic_notes = 'wims-evaluation-fixture-v2'
ORDER BY requested_student_number;

COMMIT;
