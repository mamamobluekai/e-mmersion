// These fragments use fixed SQL aliases and placeholders supplied by callers.
function coordinatorStudentScope(student, period, coordinator) {
  return `EXISTS (
    SELECT 1 FROM teacher_batch_students archive_roster
    JOIN teacher_batches archive_placement ON archive_placement.id = archive_roster.teacher_batch_id
    JOIN deployment_requests archive_request ON archive_request.teacher_batch_id = archive_placement.id
    WHERE archive_roster.student_id = ${student}
      AND archive_request.coordinator_id = ${coordinator} AND archive_request.workflow_version = 2
      AND archive_request.status = 'approved'
      AND COALESCE(archive_request.immersion_period_id, archive_placement.immersion_period_id) = ${period}
  )`;
}

function coordinatorArchivedState(record) {
  return `(${record}.archived_at IS NOT NULL OR EXISTS (
    SELECT 1 FROM coordinator_batch_archive_students archive_member
    WHERE archive_member.coordinator_id = ${record}.coordinator_id
      AND archive_member.student_id = ${record}.student_id AND archive_member.period_id = ${record}.period_id
  ))`;
}

function coordinatorWorkingStudent(student, period, coordinator, submission = null) {
  const revision = submission ? `AND archived.submission_id = ${submission}.id
    AND archived.submission_version IS NOT DISTINCT FROM ${submission}.updated_at::text
    AND lower(trim(${submission}.status)) = 'approved'` : `AND EXISTS (
    SELECT 1 FROM student_requirement_submissions current_submission
    WHERE current_submission.id = archived.submission_id
      AND current_submission.updated_at::text IS NOT DISTINCT FROM archived.submission_version
      AND lower(trim(current_submission.status)) = 'approved'
  )`;
  return `NOT EXISTS (
    SELECT 1 FROM coordinator_student_archive archived
    WHERE archived.coordinator_id = ${coordinator} AND archived.student_id = ${student}
      AND archived.period_id = ${period} AND ${coordinatorArchivedState('archived')}
      ${revision}
  )`;
}

function coordinatorWorkingBatch(batch, period, coordinator) {
  return `NOT EXISTS (
    SELECT 1 FROM coordinator_batch_archive archived
    WHERE archived.coordinator_id = ${coordinator} AND archived.batch_id = ${batch} AND archived.period_id = ${period}
  )`;
}

module.exports = { coordinatorStudentScope, coordinatorArchivedState, coordinatorWorkingStudent, coordinatorWorkingBatch };
