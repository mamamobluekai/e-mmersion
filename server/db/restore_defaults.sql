-- Restore the stock configuration from reset_keep_admin.sql.
-- Existing rows are preserved. Run this in the Supabase SQL Editor.

BEGIN;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.documentation_criteria, public.evaluation_criteria IN SHARE ROW EXCLUSIVE MODE;

INSERT INTO public.system_settings (id, system_name)
VALUES (1, 'Work Immersion Monitoring System')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.document_types (code, name, section) VALUES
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
INSERT INTO public.document_types (code, name, section, input_type, is_active, sort_order, description)
VALUES
  ('personal_information', 'Personal Information', 'personal', 'form', TRUE, 5,
   'Filled in by the student under Personal Information.'),
  ('guardian_emergency', 'Guardian & Emergency', 'guardian', 'form', TRUE, 15,
   'Filled in by the student under Guardian & Emergency.')
ON CONFLICT (code) DO NOTHING;
INSERT INTO public.documentation_criteria (id, criterion_name, points, description, sort_order) VALUES
  (1, 'Completeness of Daily Entries', 20, 'Student submits documentation for every required immersion day.', 1),
  (2, 'Accuracy of Information', 15, 'Activities, dates, times, and experiences are truthful and correctly recorded.', 2),
  (3, 'Description of Activities', 20, 'Clearly explains what the student actually did during the day.', 3),
  (4, 'Reflection and Learning', 20, 'Explains what the student learned, difficulties encountered, and how the experience improved their skills.', 4),
  (5, 'Relevance to Work Immersion', 10, 'Documentation is related to the assigned workplace, tasks, and learning competencies.', 5),
  (6, 'Organization and Presentation', 5, 'Entries are organized, readable, and properly formatted.', 6),
  (7, 'Professionalism', 5, 'Uses appropriate language and demonstrates professional attitude in documentation.', 7),
  (8, 'Supporting Evidence', 5, 'Includes appropriate evidence when required, such as photos, signatures, task records, or other verification.', 8)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.evaluation_criteria (id, category_name, indicators, sort_order) VALUES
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
INSERT INTO public.ph_holidays (holiday_date, name, is_regular) VALUES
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

DO $restore$
DECLARE
  table_name text;
  sequence_name regclass;
  required_next_id bigint;
  sequence_value bigint;
  sequence_called boolean;
BEGIN
  IF to_regclass('public.work_immersion_feedback_criteria') IS NOT NULL THEN
    INSERT INTO public.work_immersion_feedback_criteria (institution, supervisor) VALUES (
      '["The institution oriented me on workplace rules and my duties.", "My tasks matched the goals in my training plan.", "The workplace was safe and suitable for learning.", "The placement helped me develop practical skills and good work habits."]',
      '["My supervisor explained the training plan and assigned tasks clearly.", "My supervisor gave me guidance throughout the placement.", "The feedback I received helped me improve my work.", "I felt comfortable raising concerns with my supervisor."]'
    ) ON CONFLICT (id) DO NOTHING;
  END IF;

  -- The criterion inserts use explicit IDs. Advance each sequence only if needed.
  FOREACH table_name IN ARRAY ARRAY['documentation_criteria', 'evaluation_criteria'] LOOP
    sequence_name := pg_get_serial_sequence(format('public.%I', table_name), 'id')::regclass;
    IF sequence_name IS NOT NULL THEN
      EXECUTE format('SELECT COALESCE(MAX(id)::bigint + 1, 1) FROM public.%I', table_name) INTO required_next_id;
      EXECUTE format('SELECT last_value, is_called FROM %s', sequence_name) INTO sequence_value, sequence_called;
      IF required_next_id > sequence_value + (CASE WHEN sequence_called THEN 1 ELSE 0 END) THEN
        EXECUTE format('ALTER SEQUENCE %s RESTART WITH %s', sequence_name, required_next_id);
      END IF;
    END IF;
  END LOOP;
END
$restore$;

COMMIT;
