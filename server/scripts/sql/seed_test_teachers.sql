-- Local demo database. All 5 teachers sign in with Password12345.
-- These accounts start approved, with terms accepted and a password already set.
-- Localhost OTP test sign-in requires these emails in LOGIN_OTP_TEST_ACCOUNTS
-- on a development or test server. The seed only creates database records.
-- Cleanup: delete_test_teachers.sql

WITH samples(email, employee_id, first_name, last_name, phone) AS (
  VALUES
    ('teacher01.wim-demo@example.com', 'WIM-DEMO-TCH-001', 'Alma', 'Rivera', '09000011001'),
    ('teacher02.wim-demo@example.com', 'WIM-DEMO-TCH-002', 'Marco', 'Lim', '09000011002'),
    ('teacher03.wim-demo@example.com', 'WIM-DEMO-TCH-003', 'Clara', 'Soriano', '09000011003'),
    ('teacher04.wim-demo@example.com', 'WIM-DEMO-TCH-004', 'Joel', 'Torres', '09000011004'),
    ('teacher05.wim-demo@example.com', 'WIM-DEMO-TCH-005', 'Liza', 'Valdez', '09000011005')
), accounts AS (
  INSERT INTO public.users (
    email, password, role, phone, status, immersion_period_id,
    terms_accepted, terms_accepted_at, new_login_email_alerts
  )
  SELECT email, '$2b$12$DZFA1GEUUuie6itfBQLr/.42P.WrDQ76osE9aj1q0U5zTsEDjhqka',
         'teacher', phone, 'approved',
         (SELECT id FROM public.immersion_periods
          WHERE is_active
          ORDER BY ((now() AT TIME ZONE 'Asia/Manila')::date BETWEEN start_date AND end_date) DESC,
                   start_date DESC, id DESC LIMIT 1),
         true, now(), false
  FROM samples
  RETURNING id, email
)
INSERT INTO public.teachers (
  user_id, employee_id, first_name, last_name, school, department, designation
)
SELECT a.id, s.employee_id, s.first_name, s.last_name,
       'Marinduque National High School', 'Senior High School', 'Work Immersion Teacher'
FROM accounts a JOIN samples s ON s.email = a.email
RETURNING employee_id, first_name, last_name;
