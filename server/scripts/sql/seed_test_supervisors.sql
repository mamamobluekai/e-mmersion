-- Local demo database. All 3 supervisors sign in with Password12345.
-- These accounts start approved, with terms accepted and a password already set.
-- Localhost OTP test sign-in requires these emails in LOGIN_OTP_TEST_ACCOUNTS
-- on a development or test server. The seed only creates database records.
-- Cleanup: delete_test_supervisors.sql

WITH samples(email, employee_id, first_name, last_name, phone) AS (
  VALUES
    ('supervisor01.wim-demo@example.com', 'WIM-DEMO-SUP-001', 'Paolo', 'Vega', '09000012001'),
    ('supervisor02.wim-demo@example.com', 'WIM-DEMO-SUP-002', 'Rosa', 'Molina', '09000012002'),
    ('supervisor03.wim-demo@example.com', 'WIM-DEMO-SUP-003', 'Carlo', 'Dizon', '09000012003')
), accounts AS (
  INSERT INTO public.users (
    email, password, role, phone, status, immersion_period_id,
    terms_accepted, terms_accepted_at, new_login_email_alerts
  )
  SELECT email, '$2b$12$DZFA1GEUUuie6itfBQLr/.42P.WrDQ76osE9aj1q0U5zTsEDjhqka',
         'supervisor', phone, 'approved',
         (SELECT id FROM public.immersion_periods
          WHERE is_active
          ORDER BY ((now() AT TIME ZONE 'Asia/Manila')::date BETWEEN start_date AND end_date) DESC,
                   start_date DESC, id DESC LIMIT 1),
         true, now(), false
  FROM samples
  RETURNING id, email
)
INSERT INTO public.supervisors (
  user_id, employee_id, first_name, last_name, company_name, department, designation
)
SELECT a.id, s.employee_id, s.first_name, s.last_name,
       'Demo Training Services', 'Training', 'Work Immersion Supervisor'
FROM accounts a JOIN samples s ON s.email = a.email
RETURNING employee_id, first_name, last_name;
