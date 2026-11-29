const pool = require('../db');
const { getStudentSchedulesByStudent } = require('../controllers/teacherControllers/immersionSchedule.controller');
const { attendanceCredit } = require('./studentPlacementHours');
const { positiveId, requireThat } = require('./partnerDeploymentPolicy');
const { isValidManilaDate, nowInManilaDateOnly } = require('../utils/manilaDate');
const { sendSpreadsheetExport } = require('./spreadsheetExport.service');

const statusLabels = {
  complete: 'Present',
  in: 'Checked in',
  incomplete: 'Incomplete',
  absent: 'Absent',
  excused: 'Excused',
  missing: 'No record',
  notstarted: 'Not started',
  upcoming: 'Upcoming',
};

function statusForDay(record, date, today, approvedAppeal) {
  if (date > today) return 'upcoming';
  if (record?.status === 'absent' || record?.status === 'excused') return record.status;
  if (attendanceCredit(record, approvedAppeal, 0, false).validated) return 'complete';
  if (record?.check_in_time && !record.check_out_time) return date === today ? 'in' : 'incomplete';
  if (record?.check_in_time || record?.check_out_time) return 'incomplete';
  return date < today ? 'missing' : 'notstarted';
}

function verificationStatus(record, today) {
  const state = statusForDay(record, record.date, today, record.approved_appeal);
  if (state === 'complete') return record.supervisor_verified_at ? 'Present' : 'Awaiting supervisor verification';
  return { missing: 'Not recorded', notstarted: 'Not recorded' }[state] || statusLabels[state];
}

async function loadSupervisorAttendance(supervisorId, requestId, { from, to } = {}) {
  const batchId = positiveId(requestId);
  requireThat((from === undefined || isValidManilaDate(from)) && (to === undefined || isValidManilaDate(to)),
    'Enter valid start and end dates.');
  requireThat(!from || !to || from <= to, 'The end date must be on or after the start date.');

  const { rows: [batch] } = await pool.query(`
    SELECT tb.batch_label, dr.confirmed_schedule->'dates' AS dates, scheduled_makeup_dates(tb.id)::text[] AS makeup_dates
    FROM teacher_batches tb JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id
    WHERE tb.id = $1 AND tb.supervisor_id = $2 AND dr.supervisor_id = $2 AND tb.archived_at IS NULL
      AND dr.workflow_version = 2 AND dr.status = 'approved'`, [batchId, supervisorId]);
  requireThat(batch, 'Deployment not found.', 404);

  const today = nowInManilaDateOnly();
  const dateOrder = [...new Set([...(batch.dates || []), ...batch.makeup_dates])].sort();
  const workdays = dateOrder.map((date, index) => ({ date, number: index + 1 }))
    .filter(({ date }) => (!from || date >= from) && (!to || date <= to));
  const dates = workdays.map(({ date }) => date);
  const days = workdays.map(({ number }) => number);
  const { rows: roster } = await pool.query(`
    SELECT s.id AS student_id, s.first_name, s.middle_name, s.last_name, s.suffix, s.student_number,
      s.grade_level, s.track_strand, tbs.deployment_started_on, tbs.deployment_ended_on
    FROM teacher_batch_students tbs JOIN students s ON s.id = tbs.student_id
    WHERE tbs.teacher_batch_id = $1 ORDER BY s.last_name, s.first_name, s.id`, [batchId]);
  const studentIds = roster.map(({ student_id }) => student_id);
  const params = [batchId, studentIds, dates];
  const [schedules, attendance, appeals] = studentIds.length && dates.length ? await Promise.all([
    getStudentSchedulesByStudent(studentIds, { includeHistoricalDays: true }),
    pool.query(`
      SELECT id, student_id, date, status, check_in_time, check_out_time, appeal_time_in_id, appeal_time_out_id,
        supervisor_verified_at
      FROM student_attendance WHERE teacher_batch_id = $1 AND student_id = ANY($2::int[]) AND date = ANY($3::date[])`, params),
    pool.query(`
      SELECT id, student_id, attendance_type, appeal_date, excuse, file_url, file_name,
        status, teacher_comment, created_at, reviewed_at
      FROM attendance_appeals WHERE teacher_batch_id = $1 AND student_id = ANY($2::int[]) AND appeal_date = ANY($3::date[])
      ORDER BY created_at DESC, id DESC`, params),
  ]) : [new Map(), { rows: [] }, { rows: [] }];

  const recordKey = (studentId, date) => `${studentId}:${date}`;
  const records = new Map(attendance.rows.map((row) => [recordKey(row.student_id, row.date), row]));
  const appealsByDay = new Map();
  for (const appeal of appeals.rows) {
    const key = recordKey(appeal.student_id, appeal.appeal_date);
    if (!appealsByDay.has(key)) appealsByDay.set(key, []);
    appealsByDay.get(key).push(appeal);
  }

  const students = roster.flatMap(({ deployment_started_on: start, deployment_ended_on: end, ...student }) => {
    const schedule = schedules.get(student.student_id)?.find(({ teacher_batch_id }) => teacher_batch_id === batchId);
    const plannedDates = new Set(schedule?.attendance_dates.split(','));
    const entries = [];
    for (const { date, number } of workdays) {
      if ((start && date < start) || (end && date >= end)) continue;
      const key = recordKey(student.student_id, date);
      const record = records.get(key);
      const dayAppeals = appealsByDay.get(key) || [];
      if (!plannedDates.has(date) && !record && !dayAppeals.length) continue;

      const appealFor = (type, linkedId) => dayAppeals.find((appeal) => appeal.attendance_type === type && appeal.id === linkedId) ||
        dayAppeals.find((appeal) => appeal.attendance_type === type) || null;
      const statusKey = statusForDay(record, date, today, dayAppeals.some(({ status }) => status === 'approved'));
      entries.push([String(number), {
        date, status: record?.status ?? null, status_key: statusKey, status_label: statusLabels[statusKey],
        recorded: Boolean(record), record_id: record?.id ?? null,
        verified_at: record?.supervisor_verified_at ?? null,
        can_verify: statusKey === 'complete' && Boolean(record) && !record.supervisor_verified_at,
        check_in_time: record?.check_in_time ?? null, check_out_time: record?.check_out_time ?? null,
        appeal_time_in_id: record?.appeal_time_in_id ?? null, appeal_time_out_id: record?.appeal_time_out_id ?? null,
        appeal_time_in: appealFor('time_in', record?.appeal_time_in_id), appeal_time_out: appealFor('time_out', record?.appeal_time_out_id),
      }]);
    }
    return entries.length ? [{ ...student, days: Object.fromEntries(entries) }] : [];
  });
  return { batch_label: batch.batch_label, students, days, dates, today,
    summary: { total_students: students.length, days: workdays.length } };
}

const manilaTime = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

const attendanceReport = {
  sheetName: 'Student Attendance',
  filename: 'student-attendance',
  columns: [
    ['Deployment', 28, (row) => row.batch],
    ['Date', 14, (row) => row.record.date],
    ['Immersion Day', 15, (row) => row.day],
    ['Student', 32, ({ student }) => [student.first_name, student.middle_name, student.last_name, student.suffix].filter(Boolean).join(' ')],
    ['Student ID', 18, (row) => String(row.student.student_number ?? '')],
    ['Grade', 10, (row) => row.student.grade_level],
    ['Strand', 16, (row) => row.student.track_strand],
    ['Attendance', 17, (row) => row.record.status_label],
    ['Time In (PHT)', 16, ({ record }) => record.check_in_time && manilaTime.format(new Date(record.check_in_time))],
    ['Time Out (PHT)', 16, ({ record }) => record.check_out_time && manilaTime.format(new Date(record.check_out_time))],
    ['Time In Appeal', 16, (row) => row.record.appeal_time_in?.status],
    ['Time Out Appeal', 16, (row) => row.record.appeal_time_out?.status],
  ],
};

function sendSupervisorAttendanceExport(res, attendance, format) {
  const rows = attendance.days.flatMap((day) => attendance.students.flatMap((student) => student.days[day]
    ? [{ batch: attendance.batch_label, day, student, record: student.days[day] }] : []));
  requireThat(rows.length, 'There are no scheduled student records to export.', 400);
  return sendSpreadsheetExport(res, attendanceReport, rows, format);
}

module.exports = { loadSupervisorAttendance, sendSupervisorAttendanceExport, statusForDay, statusLabels, verificationStatus };
