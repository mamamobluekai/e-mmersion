const { getStudentSchedules } = require('../controllers/teacherControllers/immersionSchedule.controller');
const { nowInManilaDateOnly } = require('../utils/manilaDate');

function requiredAttendanceDays(schedule) {
  const hours = Number(schedule?.required_hours);
  const dailyHours = Number(schedule?.daily_hours);
  return hours > 0 && dailyHours > 0 ? Math.ceil(hours / dailyHours) : schedule?.dates?.length || Infinity;
}

async function listDeploymentAttendance(db, { studentId = null, supervisorId, batchId = null, institutionId = null, deploymentRequestId = null }) {
  const today = nowInManilaDateOnly();
  const { rows } = await db.query(`
    SELECT tb.id AS batch_id, tb.batch_label, dr.id AS deployment_request_id, dr.confirmed_schedule,
      pi.id AS partner_institution_id, pi.name AS partner_institution_name,
      s.id AS student_id, s.user_id, s.first_name, s.last_name, s.student_number, s.grade_level, s.track_strand, u.email,
      COUNT(DISTINCT sa.date)::int AS attendance_days,
      transfer.id IS NOT NULL AS transferred,
      (transfer.id IS NOT NULL OR cardinality(scheduled_makeup_dates(tb.id, s.id)) > 0 OR EXISTS (SELECT 1 FROM student_reassignment_requests r WHERE r.student_id = s.id
        AND r.to_deployment_request_id = dr.id AND r.status = 'approved') OR EXISTS (
        SELECT 1 FROM student_hours_adjustments sha WHERE sha.student_id = s.id AND sha.immersion_period_id = dr.immersion_period_id
      )) AS personalized
    FROM teacher_batch_students tbs
    JOIN teacher_batches tb ON tb.id = tbs.teacher_batch_id AND tb.archived_at IS NULL
    JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
    JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
    JOIN students s ON s.id = tbs.student_id
    JOIN users u ON u.id = s.user_id
    LEFT JOIN LATERAL (SELECT id FROM student_reassignment_requests r WHERE r.student_id = s.id
      AND r.from_deployment_request_id = dr.id AND r.status = 'approved' ORDER BY r.id DESC LIMIT 1) transfer ON true
    LEFT JOIN student_attendance sa ON sa.student_id = tbs.student_id AND sa.teacher_batch_id = tb.id
      AND sa.check_in_time IS NOT NULL AND sa.check_out_time IS NOT NULL
      AND sa.check_out_time > sa.check_in_time AND sa.date <= $6::date
      AND sa.status NOT IN ('absent', 'excused')
      AND ((dr.confirmed_schedule->'dates') ? sa.date::text OR sa.date = ANY(scheduled_makeup_dates(tb.id, s.id)))
      AND (tbs.deployment_started_on IS NULL OR sa.date >= tbs.deployment_started_on)
      AND (tbs.deployment_ended_on IS NULL OR sa.date < tbs.deployment_ended_on)
    WHERE ($1::int IS NULL OR tbs.student_id = $1)
      AND ($2::int IS NULL OR (tb.supervisor_id = $2 AND dr.supervisor_id = $2))
      AND ($3::int IS NULL OR tb.id = $3) AND ($4::int IS NULL OR pi.id = $4)
      AND ($5::int IS NULL OR dr.id = $5)
      AND (tbs.deployment_ended_on IS NULL OR transfer.id IS NOT NULL)
    GROUP BY tb.id, dr.id, pi.id, s.id, u.id, tbs.assigned_at, transfer.id
    ORDER BY tbs.assigned_at DESC, tb.id DESC`, [studentId, supervisorId, batchId, institutionId, deploymentRequestId, today]);
  const schedules = new Map();
  return Promise.all(rows.map(async (row) => {
    let required = requiredAttendanceDays(row.confirmed_schedule);
    let completed = row.attendance_days;
    if (row.personalized) {
      if (!schedules.has(row.student_id)) schedules.set(row.student_id, getStudentSchedules(row.student_id, { db, includeHistoricalDays: true, today }));
      const schedule = (await schedules.get(row.student_id)).find((item) => item.teacher_batch_id === row.batch_id);
      const dates = schedule?.attendance_dates.split(',').filter(Boolean) || [];
      const credited = new Set(schedule?.credited_dates);
      completed = credited.size;
      required = row.transferred ? 1 : Math.max(1, completed + dates.filter((date) => date >= today && !credited.has(date)).length +
        Math.ceil((schedule?.unscheduled_hours || 0) / (Number(schedule?.daily_hours) || 8)));
    }
    return { ...row, attendance_days: completed, required_attendance_days: required };
  }));
}

async function getDeploymentAttendance(db, studentId, supervisorId, batchId = null, institutionId = null) {
  const [placement] = await listDeploymentAttendance(db, { studentId, supervisorId, batchId, institutionId });
  return placement || null;
}

module.exports = { getDeploymentAttendance, listDeploymentAttendance };
