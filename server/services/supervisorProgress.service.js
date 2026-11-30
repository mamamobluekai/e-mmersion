const pool = require('../db');
const { nowInManilaDateOnly } = require('../utils/manilaDate');
const { loadPlacementProgress } = require('./studentPlacementProgress.service');
const { positiveId, requireThat } = require('./partnerDeploymentPolicy');
const { sendSpreadsheetExport } = require('./spreadsheetExport.service');
const { liveBatchAccess } = require('../utils/immersionBatchAccess');

async function loadSupervisorProgress(userId, { batchId, studentId, role = 'supervisor' } = {}) {
  const batchKey = batchId == null ? null : positiveId(batchId);
  const studentKey = studentId == null ? null : positiveId(studentId);
  requireThat(batchKey || studentKey, 'Choose a deployment or student.');
  const detailed = studentKey !== null;
  const today = nowInManilaDateOnly();
  const { rows: placements } = await pool.query(`
    SELECT tb.id AS batch_id, tb.batch_label, pi.name AS partner_name,
      s.id AS student_id, s.user_id, s.student_number, s.first_name, s.middle_name, s.last_name, s.suffix, s.grade_level, s.track_strand,
      tbs.deployment_ended_on IS NOT NULL AS transferred
    FROM teacher_batches tb
    JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
    JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
    LEFT JOIN teacher_batch_students tbs ON tbs.teacher_batch_id = tb.id
      AND (tbs.deployment_ended_on IS NULL OR EXISTS (
        SELECT 1 FROM student_reassignment_requests r WHERE r.student_id = tbs.student_id
          AND r.from_deployment_request_id = dr.id AND r.status = 'approved'
      ))
    LEFT JOIN students s ON s.id = tbs.student_id AND s.archived_at IS NULL
    WHERE ${liveBatchAccess[role]} AND tb.archived_at IS NULL
      AND ($2::int IS NULL OR tb.id = $2) AND ($3::int IS NULL OR s.id = $3)
    ORDER BY (tbs.deployment_ended_on IS NOT NULL),
      CASE WHEN $2::int IS NULL THEN tbs.assigned_at END DESC, tb.id DESC, s.last_name, s.first_name, s.id`,
  [userId, batchKey, studentKey]);
  requireThat(placements.length, detailed ? 'Student placement not found.' : 'Deployment not found.', 404);
  const { batch_id: selected, batch_label, partner_name } = placements[0];
  const batch = { batch_id: selected, batch_label, partner_name };
  const roster = placements.filter((row) => row.batch_id === selected && row.student_id);
  if (!roster.length) return { batch, students: [] };

  const progress = await loadPlacementProgress(roster, { detailed, today });
  const students = progress.map(({ batch_id, batch_label: label, partner_name: partner, ...student }) => student);
  return detailed ? { batch, student: students[0] } : { batch, students };
}

const studentProgressReport = {
  sheetName: 'Student Progress',
  filename: 'student-progress',
  columns: [
    ['Deployment', 28, (row) => row.batch_label],
    ['Student', 32, ({ student }) => [student.first_name, student.middle_name, student.last_name, student.suffix].filter(Boolean).join(' ')],
    ['Student ID', 18, (row) => String(row.student.student_number ?? '')],
    ['Grade', 10, (row) => row.student.grade_level],
    ['Strand', 16, (row) => row.student.track_strand],
    ['Placement status', 18, ({ student }) => student.transferred ? 'Transferred' : 'Assigned'],
    ['Credited hours', 16, ({ student }) => student.hours.credited],
    ['Required hours', 16, ({ student }) => student.hours.required || null],
    ['Hours at this placement', 24, ({ student }) => student.hours.local],
    ['Remaining hours', 18, ({ student }) => student.hours.required ? student.hours.remaining : null],
    ['Requirements approved', 24, ({ student }) => student.requirements.approved],
    ['Requirements total', 19, ({ student }) => student.requirements.total],
    ['Attendance days completed', 27, ({ student }) => student.attendance.completed],
    ['Documentation Reviewed', 25, ({ student }) => student.documentation.completed],
    ['Documentation Expected', 25, ({ student }) => student.documentation.total],
  ],
};

function sendSupervisorProgressExport(res, batches, format) {
  const rows = batches.flatMap((batch) => (batch.students || []).map((student) => ({
    batch_label: batch.batch.batch_label, student,
  })));
  requireThat(rows.length, 'There are no students to export.', 400);
  return sendSpreadsheetExport(res, studentProgressReport, rows, format);
}

module.exports = { loadSupervisorProgress, sendSupervisorProgressExport };
