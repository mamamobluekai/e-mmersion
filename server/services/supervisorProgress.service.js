const pool = require('../db');
const { nowInManilaDateOnly } = require('../utils/manilaDate');
const { getStudentSchedulesByStudent } = require('../controllers/teacherControllers/immersionSchedule.controller');
const { getRequirementProgress } = require('./studentJourney.service');
const { attendanceCredit, roundHours } = require('./studentPlacementHours');
const { statusForDay, statusLabels } = require('./supervisorAttendance.service');
const { positiveId, requireThat, CREDITABLE_HOURS_PER_DAY } = require('./partnerDeploymentPolicy');
const { sendSpreadsheetExport } = require('./spreadsheetExport.service');

async function loadSupervisorProgress(supervisorId, { batchId, studentId } = {}) {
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
    WHERE tb.supervisor_id = $1 AND dr.supervisor_id = $1 AND tb.archived_at IS NULL
      AND ($2::int IS NULL OR tb.id = $2) AND ($3::int IS NULL OR s.id = $3)
    ORDER BY (tbs.deployment_ended_on IS NOT NULL),
      CASE WHEN $2::int IS NULL THEN tbs.assigned_at END DESC, tb.id DESC, s.last_name, s.first_name, s.id`,
  [supervisorId, batchKey, studentKey]);
  requireThat(placements.length, detailed ? 'Student placement not found.' : 'Deployment not found.', 404);
  const { batch_id: selected, batch_label, partner_name } = placements[0];
  const batch = { batch_id: selected, batch_label, partner_name };
  const roster = placements.filter((row) => row.batch_id === selected && row.student_id);
  if (!roster.length) return { batch, students: [] };

  const studentIds = roster.map((row) => row.student_id);
  const params = [selected, studentIds];
  const [requirements, schedules, attendance, documentation, appeals] = await Promise.all([
    getRequirementProgress(roster.map((row) => row.user_id), { includeChecklist: detailed }),
    getStudentSchedulesByStudent(studentIds, { includeHistoricalDays: true }),
    pool.query(`SELECT student_id, date, status, check_in_time, check_out_time FROM student_attendance
      WHERE teacher_batch_id = $1 AND student_id = ANY($2::int[])`, params),
    pool.query(`SELECT student_id, date, status, teacher_score FROM student_daily_documentation
      WHERE teacher_batch_id = $1 AND student_id = ANY($2::int[])`, params),
    pool.query(`SELECT DISTINCT student_id, appeal_date AS date FROM attendance_appeals
      WHERE teacher_batch_id = $1 AND student_id = ANY($2::int[]) AND status = 'approved'`, params),
  ]);
  const dayKey = (row) => `${row.student_id}:${row.date}`;
  const attendanceDays = new Map(attendance.rows.map((row) => [dayKey(row), row]));
  const documentationDays = new Map(documentation.rows.map((row) => [dayKey(row), row]));
  const approvedAppeals = new Set(appeals.rows.map(dayKey));
  const recordedOnly = process.env.STUDENT_JOURNEY_RECORDED_HOURS_ONLY === 'true';

  const students = roster.map(({ batch_id, batch_label: label, partner_name: partner, user_id: userId, ...student }) => {
    const schedule = schedules.get(student.student_id)?.find((row) => row.teacher_batch_id === selected);
    const { studentId: _, ...requirementSummary } = requirements.get(userId);
    const individualized = schedule?.required_target != null;
    const daily = Number(schedule?.daily_hours) || CREDITABLE_HOURS_PER_DAY;
    const dates = schedule?.attendance_dates ? schedule.attendance_dates.split(',') : [];
    const days = dates.map((date) => {
      const key = dayKey({ student_id: student.student_id, date });
      const record = date <= today ? attendanceDays.get(key) : null;
      const journal = date <= today ? documentationDays.get(key) : null;
      const approved = approvedAppeals.has(key);
      const state = statusForDay(record, date, today, approved);
      const evidence = attendanceCredit(record, approved, schedule.day_hours?.[date] ?? daily, recordedOnly);
      const credit = state === 'complete' ? (recordedOnly && !individualized ? evidence.elapsed : evidence.credited) : 0;
      return {
        date, number: schedule.day_numbers[date], makeup: schedule.makeup_dates.includes(date),
        attendance: statusLabels[state], attendance_state: state, credited: credit,
        time_in: record?.check_in_time ?? null, time_out: record?.check_out_time ?? null,
        documentation: journal?.status ?? (date > today ? 'Upcoming' : 'No submission'),
        documentation_done: journal?.status === 'reviewed' || journal?.status === 'graded',
        score: journal?.teacher_score ?? null,
      };
    });
    const expectedDocs = individualized ? days.filter((day) => day.credited > 0 ||
      day.date >= today && ['upcoming', 'notstarted', 'in', 'incomplete'].includes(day.attendance_state)) : days;
    const localHours = roundHours(days.reduce((sum, day) => sum + day.credited, 0));
    const required = Number(schedule?.required_target ?? schedule?.period_hours) || 0;
    const credited = individualized ? schedule.period_earned_hours : localHours;
    return {
      ...student, requirements: requirementSummary,
      hours: { credited, required, local: localHours, remaining: Math.max(0, roundHours(required - credited)) },
      attendance: { completed: days.filter((day) => day.attendance_state === 'complete').length, total: days.length },
      documentation: { completed: expectedDocs.filter((day) => day.documentation_done).length, total: expectedDocs.length },
      ...(detailed ? { days } : {}),
    };
  });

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
    ['Journals reviewed', 20, ({ student }) => student.documentation.completed],
    ['Journals expected', 20, ({ student }) => student.documentation.total],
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
