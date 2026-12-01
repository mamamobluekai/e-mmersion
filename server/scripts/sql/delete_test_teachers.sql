-- Remove accounts created by seed_test_teachers.sql.
-- Match the role, fixture employee ID and exact email. The profile is removed
-- through its user_id foreign key. RETURNING lists the accounts deleted.

DELETE FROM public.users AS u
USING public.teachers AS p, (VALUES
  ('teacher01.wim-demo@example.com', 'WIM-DEMO-TCH-001'),
  ('teacher02.wim-demo@example.com', 'WIM-DEMO-TCH-002'),
  ('teacher03.wim-demo@example.com', 'WIM-DEMO-TCH-003'),
  ('teacher04.wim-demo@example.com', 'WIM-DEMO-TCH-004'),
  ('teacher05.wim-demo@example.com', 'WIM-DEMO-TCH-005')
) AS sample(email, employee_id)
WHERE u.id = p.user_id AND u.role = 'teacher'
  AND u.email = sample.email AND p.employee_id = sample.employee_id
RETURNING u.email;
