const accessibleDeployments = `
  SELECT tb.id, tb.batch_label, dr.partner_institution_id, dr.confirmed_schedule
  FROM teacher_batches tb
  JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
  WHERE tb.archived_at IS NULL AND (
    $2::text = 'admin'
    OR ($2 = 'supervisor' AND tb.supervisor_id = $1 AND dr.supervisor_id = $1)
    OR ($2 = 'coordinator' AND EXISTS (
      SELECT 1 FROM coordinators c WHERE c.id = tb.coordinator_id AND c.user_id = $1
    ))
    OR ($2 = 'teacher' AND EXISTS (
      SELECT 1 FROM teachers t WHERE t.user_id = $1 AND (t.id = tb.teacher_id OR EXISTS (
        SELECT 1 FROM partner_deployment_teachers link
        WHERE link.deployment_request_id = dr.id AND link.teacher_id = t.id
      ))
    ))
  )`;

const assignedWorkday = `
  ((d.confirmed_schedule->'dates') ? sdd.date::text OR sdd.date = ANY(scheduled_makeup_dates(d.id, sdd.student_id)))
  AND (tbs.deployment_started_on IS NULL OR sdd.date >= tbs.deployment_started_on)
  AND (tbs.deployment_ended_on IS NULL OR sdd.date < tbs.deployment_ended_on)`;

module.exports = { accessibleDeployments, assignedWorkday };
