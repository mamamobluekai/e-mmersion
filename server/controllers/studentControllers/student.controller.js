const pool = require('../../db/');
const { nowInManilaDateOnly } = require('../../utils/manilaDate');
const { getStudentSchedules } = require('../teacherControllers/immersionSchedule.controller');
const { placementIsOngoing } = require('../../services/partnerDeploymentPolicy');
const {
  getOrCreateStudent,
  getOrCreateSubmission,
} = require('../coordinatorControllers/regexes/requirementsHelpers');

const getMySubmissionStatus = async (req, res) => {
  try {
    const client = await pool.connect();
    try {
      const student = await getOrCreateStudent(client, req.user.id, {});
      const submission = await getOrCreateSubmission(client, student, req.user.id);
      res.json({ submission });
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('getMySubmissionStatus error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

// Preserve the legacy response shape for clients that still use /progress.
const getProgress = async (req, res) => {
  const journey = res.locals.studentJourney;
  const expectedDocumentation = journey.expectedDocumentation ?? journey.documentation;
  const [certificate] = journey.certificate.id
    ? (await pool.query(
        `SELECT c.id, c.certificate_number, c.full_name, c.completion_date, c.created_at
         FROM certificates c JOIN students s ON s.id = c.student_id
         WHERE s.user_id = $1 AND c.id = $2 AND NULLIF(c.cloudinary_url, '') IS NOT NULL`,
        [req.user.id, journey.certificate.id]
      )).rows
    : [];
  res.set('Cache-Control', 'private, no-store').json({
    requirements: {
      approved: journey.requirements.complete,
      status: journey.requirements.status,
      required: journey.requirements.total,
      uploaded: journey.requirements.approved,
    },
    documentation: {
      graded: expectedDocumentation.completed === expectedDocumentation.total,
      total: expectedDocumentation.total,
      submitted: journey.days.filter((day) => day.documentation.expected && ['Submitted', 'Completed'].includes(day.documentation.status)).length,
      verified: expectedDocumentation.completed,
    },
    attendance: {
      complete: journey.attendance.completed === journey.attendance.total,
      days: journey.attendance.completed,
      scheduled: journey.attendance.total,
      required: journey.attendance.total,
    },
    completed: journey.stages.post === 'completed',
    certificate: certificate ? { issued: true, ...certificate } : { issued: false },
  });
};

// GET /api/student/placement/me
// Returns the student's work immersion batch details: the batch label, the
// assigned teacher, supervisor, coordinator, and the fellow students who share
// the finalized agreement. The placement response is scoped to this student.
const getMyPlacementInfo = async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const studentRow = await pool.query(
      'SELECT id, archived_at FROM students WHERE user_id = $1',
      [req.user.id]
    );
    if (!studentRow.rows.length) {
      return res.json({ placement: null, placements: [], assignment: null });
    }
    const { id: studentId, archived_at: archivedAt } = studentRow.rows[0];

    const batchResult = await pool.query(
      `SELECT tb.id AS batch_id,
              tb.batch_label,
              approval.decided_at AS approval_date,
              approval.student_id IS NOT NULL AS accepted,
              tbs.deployment_started_on, tbs.deployment_ended_on,
              dr.id AS deployment_id, dr.immersion_period_id,
              dr.confirmed_schedule->>'start' AS start_date,
              dr.confirmed_schedule->>'end' AS end_date,
              dr.confirmed_schedule->'windows' AS attendance_windows,
              COALESCE(NULLIF(dr.confirmed_schedule->>'notes', ''), dr.proposal->>'notes') AS instructions,
              COALESCE(team.members, '[]'::jsonb) AS teachers,
              sv.first_name AS supervisor_first_name,
              sv.last_name AS supervisor_last_name,
              COALESCE(pi.name, sv.company_name) AS company_name,
              pi.cover_photo_url,
              COALESCE(to_jsonb(dr)->'proposal'->>'worksite', pi.address, sv.company_address) AS company_address,
              su.email AS supervisor_email,
              c.first_name AS coordinator_first_name,
              c.last_name AS coordinator_last_name,
              cu.email AS coordinator_email
       FROM teacher_batch_students tbs
       JOIN teacher_batches tb ON tb.id = tbs.teacher_batch_id
       JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
       JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
       LEFT JOIN partner_student_assignments approval ON approval.deployment_request_id = dr.id
         AND approval.student_id = tbs.student_id AND approval.status = 'accepted'
       LEFT JOIN LATERAL (
         SELECT jsonb_agg(jsonb_build_object('id', t.id, 'first_name', t.first_name, 'last_name', t.last_name,
           'department', t.department, 'email', tu.email) ORDER BY t.id) AS members
         FROM partner_deployment_teachers link JOIN teachers t ON t.id = link.teacher_id
         JOIN users tu ON tu.id = t.user_id WHERE link.deployment_request_id = dr.id
       ) team ON true
       LEFT JOIN supervisors sv ON sv.user_id = tb.supervisor_id
       LEFT JOIN users su ON su.id = tb.supervisor_id
       LEFT JOIN coordinators c ON c.id = tb.coordinator_id
       LEFT JOIN users cu ON cu.id = c.user_id
       WHERE tbs.student_id = $1 AND tb.archived_at IS NULL AND (tbs.deployment_ended_on IS NULL OR EXISTS (
         SELECT 1 FROM student_reassignment_requests r WHERE r.student_id = $1 AND r.status = 'approved'
           AND r.from_deployment_request_id = dr.id))
       ORDER BY CASE WHEN tbs.deployment_ended_on IS NULL THEN 0 ELSE 1 END,
         tbs.assigned_at DESC NULLS LAST, dr.id DESC`,
      [studentId]
    );

    const { rows: [assignment] } = await pool.query(`SELECT a.status, a.submitted_at, a.decided_at,
      a.rejection_reason, pi.name AS partner_name,
      CASE WHEN a.status IN ('pending', 'accepted') THEN pi.cover_photo_url END AS cover_photo_url
      FROM partner_student_assignments a JOIN deployment_requests dr ON dr.id = a.deployment_request_id
      JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
      WHERE a.student_id = $1 AND (a.status IN ('pending', 'rejected') OR (a.status = 'accepted' AND dr.teacher_batch_id IS NULL))
      ORDER BY a.submitted_at DESC LIMIT 1`, [studentId]);

    const today = nowInManilaDateOnly();
    const schedules = await getStudentSchedules(studentId, { includeHistoricalDays: true, today });
    const byBatch = new Map(schedules.map((row) => [row.teacher_batch_id, row]));
    const placements = batchResult.rows.map((batch) => {
      const schedule = byBatch.get(batch.batch_id);
      const dates = schedule?.attendance_dates.split(',').filter(Boolean) || [];
      const start = batch.deployment_started_on || batch.start_date;
      const agreedEnd = batch.end_date;
      return {
        batch_id: batch.batch_id,
        batch_label: batch.batch_label,
        deployment_id: batch.deployment_id,
        approval_date: batch.approval_date,
        company_name: batch.company_name,
        cover_photo_url: batch.cover_photo_url,
        company_address: batch.company_address,
        start_date: start,
        end_date: dates.at(-1) || null,
        status: batch.deployment_ended_on ? 'Transferred' : today < start ? 'Approved' :
          today > (dates.at(-1) || batch.end_date) ? 'Completed' : 'Ongoing',
        can_request_reassignment: Boolean(!archivedAt && batch.immersion_period_id && batch.accepted &&
          !batch.deployment_ended_on && placementIsOngoing(today, start, agreedEnd)),
        required_hours: Number(schedule?.required_target ?? schedule?.period_hours) || null,
        unscheduled_hours: batch.deployment_ended_on ? 0 : schedule?.unscheduled_hours || 0,
        attendance_dates: dates,
        makeup_dates: dates.filter((date) => schedule?.makeup_dates?.includes(date)),
        attendance_windows: batch.attendance_windows,
        instructions: batch.instructions,
        teachers: batch.teachers,
        supervisor: batch.supervisor_first_name || batch.supervisor_last_name
          ? {
              first_name: batch.supervisor_first_name,
              last_name: batch.supervisor_last_name,
              email: batch.supervisor_email,
            }
          : null,
        coordinator: batch.coordinator_first_name || batch.coordinator_last_name
          ? {
              first_name: batch.coordinator_first_name,
              last_name: batch.coordinator_last_name,
              email: batch.coordinator_email,
            }
          : null,
      };
    });
    res.json({ placement: placements[0] || null, placements, assignment: assignment || null });
  } catch (err) {
    console.error('getMyPlacementInfo error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

module.exports = {
  getMySubmissionStatus,
  getProgress,
  getMyPlacementInfo,
};
