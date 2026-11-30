-- Supabase SQL Editor. NULL keeps the only active admin with a profile.
-- If there are several, set keep_admin_email to the exact email to keep.
-- Leave apply_reset = false for a preview. Set it to true to apply the reset.
-- This is a manual reset script. Keep it out of the migration runner.

BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL lock_timeout = '5s';

DO $reset$
DECLARE
  keep_admin_email text := NULL;
  apply_reset boolean := false;
  restore_defaults boolean := false;
  admin_count integer;
  table_list text;
  table_count integer;
  table_name text;
  unlisted_tables text;
  has_rows boolean;
  sequence_name text;
  next_id bigint;
  app_tables constant text[] := ARRAY[
    'account_devices', 'account_login_events', 'account_sessions', 'admins',
    'archive_deployment_requests', 'archive_periods', 'archive_teacher_batches', 'archive_users',
    'attendance_appeals', 'attendance_config', 'attendance_push_reminders', 'attendance_push_subscriptions',
    'audit_logs', 'batch_group_message_replies', 'batch_group_messages', 'certificate_templates',
    'certificates', 'coordinator_batch_archive', 'coordinator_batch_archive_students', 'coordinator_deployment_batches',
    'coordinator_student_archive', 'coordinators', 'csrf_secrets', 'deployment_request_students',
    'deployment_requests', 'device_verification_challenges', 'document_types', 'documentation_criteria',
    'evaluation_criteria', 'evaluations', 'feed_comments', 'feed_likes',
    'feed_posts', 'feed_survey_options', 'feed_survey_responses', 'file_upload_audit',
    'files', 'gps_logs', 'grade_appeals', 'immersion_periods',
    'login_attempts', 'login_otp_verifications', 'notifications', 'partner_deployment_events',
    'partner_deployment_supervisors', 'partner_deployment_teachers', 'partner_institution_supervisor_history', 'partner_institutions',
    'partner_student_assignments', 'password_reset_tokens', 'personal_activity_history', 'ph_holidays',
    'profile_change_requests', 'refresh_tokens', 'retired_deployment_requests', 'revoked_tokens',
    'security_events', 'student_account_reports', 'student_attendance', 'student_daily_documentation',
    'student_documents', 'student_evaluations', 'student_form_requirement_verifications', 'student_hours_adjustments',
    'student_locations', 'student_makeup_workdays', 'student_reassignment_requests', 'student_requirement_status_history',
    'student_requirement_statuses', 'student_requirement_submissions', 'students', 'submission_logs',
    'supervisor_batch_archive_events', 'supervisor_reports', 'supervisors', 'support_report_activity_logs',
    'support_report_attachments', 'support_report_replies', 'support_reports', 'system_settings',
    'teacher_batch_archive_events', 'teacher_batch_students', 'teacher_batches', 'teacher_finished_student_records',
    'teachers', 'users', 'work_immersion_blocked_dates', 'work_immersion_feedback',
    'work_immersion_feedback_criteria', 'work_immersion_schedules'
  ];
BEGIN
  IF apply_reset THEN
    LOCK TABLE public.users, public.admins IN ACCESS EXCLUSIVE MODE;
  END IF;
  CREATE TEMP TABLE reset_saved_user ON COMMIT DROP AS
    SELECT u.*
    FROM public.users u
    JOIN public.admins a ON a.user_id = u.id
    WHERE u.role = 'admin' AND u.status IN ('approved', 'active')
      AND (keep_admin_email IS NULL OR lower(u.email) = lower(btrim(keep_admin_email)));

  SELECT count(*) INTO admin_count FROM pg_temp.reset_saved_user;
  IF admin_count = 0 THEN
    RAISE EXCEPTION 'No active admin with a profile matched. Reset cancelled.';
  ELSIF admin_count > 1 THEN
    RAISE EXCEPTION 'More than one active admin matched. Set keep_admin_email to the exact email to keep. Reset cancelled.';
  END IF;
  SELECT email INTO keep_admin_email FROM pg_temp.reset_saved_user;

  CREATE TEMP TABLE reset_saved_admin ON COMMIT DROP AS
    SELECT a.* FROM public.admins a JOIN pg_temp.reset_saved_user u ON u.id = a.user_id;

  UPDATE pg_temp.reset_saved_user SET immersion_period_id = NULL;

  SELECT string_agg(format('ONLY %I.%I', n.nspname, c.relname), ', ' ORDER BY c.relname)
           FILTER (WHERE c.relkind = 'r' AND c.relname = ANY(app_tables)),
         count(*) FILTER (WHERE c.relkind = 'r' AND c.relname = ANY(app_tables)),
         string_agg(format('%I', c.relname), ', ' ORDER BY c.relname)
           FILTER (WHERE c.relkind <> 'r' OR c.relname <> ALL(app_tables))
    INTO table_list, table_count, unlisted_tables
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'f', 'm');

  IF unlisted_tables IS NOT NULL THEN
    RAISE EXCEPTION 'Unreviewed public relations found: %. Review the application table list before resetting.', unlisted_tables;
  END IF;

  IF NOT apply_reset THEN
    RAISE NOTICE 'Preview only. % application tables found. Admin to keep: %. Set apply_reset to true to apply.', table_count, keep_admin_email;
    RETURN;
  END IF;

  -- RESTRICT rolls back the reset if an unlisted table references an app table.
  EXECUTE 'TRUNCATE TABLE ' || table_list || ' RESTART IDENTITY RESTRICT';
  INSERT INTO public.users SELECT * FROM pg_temp.reset_saved_user;
  INSERT INTO public.admins SELECT * FROM pg_temp.reset_saved_admin;

  -- Optional stock app configuration. Prior custom configuration is cleared either way.
  IF restore_defaults THEN
    INSERT INTO system_settings (id, system_name)
      SELECT 1, 'Work Immersion Monitoring System'
      WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE id = 1);
    INSERT INTO document_types (code, name, section) VALUES
      ('guardian_consent', 'Guardian Consent', 'guardian'),
      ('medical_certificate', 'Medical Certificate', 'medical'),
      ('accident_insurance', 'Accident Insurance', 'medical'),
      ('vaccination_record', 'Vaccination Record', 'medical'),
      ('emergency_contact_form', 'Emergency Contact Form', 'medical'),
      ('form_138', 'Form 138', 'academic'),
      ('good_moral', 'Good Moral Certificate', 'academic'),
      ('psa_birth_certificate', 'PSA Birth Certificate', 'academic'),
      ('id_picture', 'ID Picture', 'academic'),
      ('student_profile_form', 'Student Profile Form', 'academic')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO document_types (code, name, section, input_type, is_active, sort_order, description)
    VALUES
      ('personal_information', 'Personal Information', 'personal', 'form', TRUE, 5,
       'Filled in by the student under Personal Information.'),
      ('guardian_emergency', 'Guardian & Emergency', 'guardian', 'form', TRUE, 15,
       'Filled in by the student under Guardian & Emergency.')
    ON CONFLICT (code) DO NOTHING;
    INSERT INTO documentation_criteria (id, criterion_name, points, description, sort_order) VALUES
      (1, 'Completeness of Daily Entries', 20, 'Student submits documentation for every required immersion day.', 1),
      (2, 'Accuracy of Information', 15, 'Activities, dates, times, and experiences are truthful and correctly recorded.', 2),
      (3, 'Description of Activities', 20, 'Clearly explains what the student actually did during the day.', 3),
      (4, 'Reflection and Learning', 20, 'Explains what the student learned, difficulties encountered, and how the experience improved their skills.', 4),
      (5, 'Relevance to Work Immersion', 10, 'Documentation is related to the assigned workplace, tasks, and learning competencies.', 5),
      (6, 'Organization and Presentation', 5, 'Entries are organized, readable, and properly formatted.', 6),
      (7, 'Professionalism', 5, 'Uses appropriate language and demonstrates professional attitude in documentation.', 7),
      (8, 'Supporting Evidence', 5, 'Includes appropriate evidence when required, such as photos, signatures, task records, or other verification.', 8)
    ON CONFLICT (id) DO UPDATE SET
      criterion_name = EXCLUDED.criterion_name,
      points = EXCLUDED.points,
      description = EXCLUDED.description,
      sort_order = EXCLUDED.sort_order,
      updated_at = CURRENT_TIMESTAMP;
    INSERT INTO evaluation_criteria (id, category_name, indicators, sort_order) VALUES
    (1, 'Teamwork', '["Works cooperatively with team members","Contributes to team goals","Shares information and resources","Respects team members'' ideas and opinions","Resolves conflicts constructively"]', 1),
    (2, 'Communication', '["Expresses ideas clearly","Listens actively to others","Follows instructions accurately","Asks for clarification when needed"]', 2),
    (3, 'Attendance and Punctuality', '["Arrives on time for work","Attends all scheduled activities","Notifies supervisor of absences promptly"]', 3),
    (4, 'Productivity/Resilience', '["Completes tasks within deadlines","Maintains quality of work under pressure","Adapts to changing priorities","Bounces back from setbacks","Manages time effectively","Handles multiple tasks efficiently"]', 4),
    (5, 'Initiative/Proactivity', '["Seeks out additional responsibilities","Identifies areas for improvement","Takes initiative without being asked","Offers innovative solutions","Demonstrates self-direction","Volunteers for challenging tasks"]', 5),
    (6, 'Judgemental/Decision Making', '["Makes sound decisions","Considers consequences before acting","Seeks guidance when appropriate"]', 6),
    (7, 'Dependability/Reliability', '["Completes assigned tasks consistently","Follows through on commitments","Can be trusted with confidential information","Takes responsibility for actions"]', 7),
    (8, 'Attitude', '["Demonstrates positive outlook","Shows enthusiasm for work","Accepts constructive feedback","Treats others with respect","Maintains professional demeanor"]', 8),
    (9, 'Professionalism', '["Maintains appropriate appearance","Uses professional language","Adheres to company policies","Demonstrates ethical behavior"]', 9)
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO ph_holidays (holiday_date, name, is_regular) VALUES
      (DATE '2024-01-01', 'New Year''s Day', true),
      (DATE '2024-04-09', 'Araw ng Kagitingan (Rizal Day)', true),
      (DATE '2024-05-01', 'Labor Day', true),
      (DATE '2024-06-12', 'Independence Day', true),
      (DATE '2024-08-21', 'Ninoy Aquino Day', false),
      (DATE '2024-11-30', 'Bonifacio Day', true),
      (DATE '2024-12-25', 'Christmas Day', true),
      (DATE '2024-12-30', 'Rizal Day', true),
      (DATE '2024-12-31', 'New Year''s Eve', false),
      (DATE '2025-01-01', 'New Year''s Day', true),
      (DATE '2025-04-09', 'Araw ng Kagitingan (Rizal Day)', true),
      (DATE '2025-05-01', 'Labor Day', true),
      (DATE '2025-06-12', 'Independence Day', true),
      (DATE '2025-08-21', 'Ninoy Aquino Day', false),
      (DATE '2025-11-30', 'Bonifacio Day', true),
      (DATE '2025-12-25', 'Christmas Day', true),
      (DATE '2025-12-30', 'Rizal Day', true),
      (DATE '2025-12-31', 'New Year''s Eve', false),
      (DATE '2026-01-01', 'New Year''s Day', true),
      (DATE '2026-04-09', 'Araw ng Kagitingan (Rizal Day)', true),
      (DATE '2026-05-01', 'Labor Day', true),
      (DATE '2026-06-12', 'Independence Day', true),
      (DATE '2026-08-21', 'Ninoy Aquino Day', false),
      (DATE '2026-11-30', 'Bonifacio Day', true),
      (DATE '2026-12-25', 'Christmas Day', true),
      (DATE '2026-12-30', 'Rizal Day', true),
      (DATE '2026-12-31', 'New Year''s Eve', false)
    ON CONFLICT (holiday_date) DO NOTHING;
    IF to_regclass('public.work_immersion_feedback_criteria') IS NOT NULL THEN
      INSERT INTO public.work_immersion_feedback_criteria (institution, supervisor) VALUES (
        '["The institution oriented me on workplace rules and my duties.", "My tasks matched the goals in my training plan.", "The workplace was safe and suitable for learning.", "The placement helped me develop practical skills and good work habits."]',
        '["My supervisor explained the training plan and assigned tasks clearly.", "My supervisor gave me guidance throughout the placement.", "The feedback I received helped me improve my work.", "I felt comfortable raising concerns with my supervisor."]'
      ) ON CONFLICT (id) DO NOTHING;
    END IF;
  END IF;

  -- Explicitly restored IDs do not advance their sequences.
  FOREACH table_name IN ARRAY ARRAY['users', 'admins', 'documentation_criteria', 'evaluation_criteria'] LOOP
    IF to_regclass(format('public.%I', table_name)) IS NOT NULL THEN
      sequence_name := pg_get_serial_sequence(format('public.%I', table_name), 'id');
      IF sequence_name IS NOT NULL THEN
        EXECUTE format('SELECT coalesce(max(id)::bigint + 1, 1) FROM public.%I', table_name) INTO next_id;
        EXECUTE format('ALTER SEQUENCE %s RESTART WITH %s', sequence_name, next_id);
      END IF;
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM public.users) <> 1 OR (SELECT count(*) FROM public.admins) <> 1 THEN
    RAISE EXCEPTION 'Reset failed verification. Expected one admin account and one admin profile.';
  END IF;

  FOR table_name IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY(app_tables)
      AND tablename NOT IN ('users', 'admins')
      AND (NOT restore_defaults OR tablename NOT IN ('system_settings', 'document_types', 'documentation_criteria',
        'evaluation_criteria', 'ph_holidays', 'work_immersion_feedback_criteria'))
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', table_name) INTO has_rows;
    IF has_rows THEN RAISE EXCEPTION 'Reset failed verification. Table % still contains rows.', table_name; END IF;
  END LOOP;

  RAISE NOTICE 'Reset verified for % application tables. Admin kept: %.', table_count, keep_admin_email;
END
$reset$;

COMMIT;

-- Read persisted totals after the transaction.
SELECT role, count(*) AS accounts FROM public.users GROUP BY role ORDER BY role;
