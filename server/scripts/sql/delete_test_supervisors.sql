-- Remove accounts created by seed_test_supervisors.sql.
-- Match the role, fixture employee ID and exact email. The profile is removed
-- through its user_id foreign key. RETURNING lists the accounts deleted.

DELETE FROM public.users AS u
USING public.supervisors AS p, (VALUES
  ('supervisor01.wim-demo@example.com', 'WIM-DEMO-SUP-001'),
  ('supervisor02.wim-demo@example.com', 'WIM-DEMO-SUP-002'),
  ('supervisor03.wim-demo@example.com', 'WIM-DEMO-SUP-003')
) AS sample(email, employee_id)
WHERE u.id = p.user_id AND u.role = 'supervisor'
  AND u.email = sample.email AND p.employee_id = sample.employee_id
RETURNING u.email;
