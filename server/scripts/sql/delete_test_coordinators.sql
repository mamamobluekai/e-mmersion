-- Remove accounts created by seed_test_coordinators.sql.
-- Match the role, fixture employee ID and exact email. The profile is removed
-- through its user_id foreign key. RETURNING lists the accounts deleted.

DELETE FROM public.users AS u
USING public.coordinators AS p, (VALUES
  ('coordinator01.wim-demo@example.com', 'WIM-DEMO-COO-001'),
  ('coordinator02.wim-demo@example.com', 'WIM-DEMO-COO-002')
) AS sample(email, employee_id)
WHERE u.id = p.user_id AND u.role = 'coordinator'
  AND u.email = sample.email AND p.employee_id = sample.employee_id
RETURNING u.email;
