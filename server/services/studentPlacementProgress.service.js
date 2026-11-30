const pool = require('../db');
const { nowInManilaDateOnly } = require('../utils/manilaDate');
const { getStudentSchedulesByStudent } = require('../controllers/teacherControllers/immersionSchedule.controller');
const { getRequirementProgress } = require('./studentJourney.service');
const { attendanceCredit, roundHours } = require('./studentPlacementHours');
const { statusForDay, statusLabels } = require('./supervisorAttendance.service');
const { CREDITABLE_HOURS_PER_DAY } = require('./partnerDeploymentPolicy');

async function loadPlacementProgress(placements, {
  detailed = false, today = nowInManilaDateOnly(), db = pool, periodId = null, usePlacementPeriod = false,
} = {}) {
  if (!placements.length) return [];
  const studentIds = [...new Set(placements.map((row) => row.student_id))];
  const pairs = [placements.map((row) => row.batch_id), placements.map((row) => row.student_id)];
  const selected = `JOIN unnest($1::int[], $2::int[]) AS placement(batch_id, student_id)
    ON record.teacher_batch_id = placement.batch_id AND record.student_id = placement.student_id`;
  const requirementPeriod = (row) => (usePlacementPeriod ? row.period_id : periodId) ?? null;
  const studentsByPeriod = new Map();
  for (const row of placements) {
    const period = requirementPeriod(row);
    if (!studentsByPeriod.has(period)) studentsByPeriod.set(period, new Set());
    studentsByPeriod.get(period).add(row.user_id);
  }
  const loads = [
    async () => {
      const results = new Map();
      for (const [period, users] of studentsByPeriod) {
        results.set(period, await getRequirementProgress([...users], { includeChecklist: detailed, db, periodId: period }));
      }
      return results;
    },
    () => getStudentSchedulesByStudent(studentIds, { includeHistoricalDays: true, today, db }),
    () => db.query(`SELECT record.teacher_batch_id, record.student_id, record.date, record.status, check_in_time, check_out_time
      FROM student_attendance record ${selected}`, pairs),
    () => db.query(`SELECT record.teacher_batch_id, record.student_id, record.date, record.status, teacher_score
      FROM student_daily_documentation record ${selected}`, pairs),
    () => db.query(`SELECT DISTINCT record.teacher_batch_id, record.student_id, appeal_date AS date
      FROM attendance_appeals record ${selected} WHERE record.status = 'approved'`, pairs),
  ];
  const results = [];
  if (db === pool) {
    results.push(...await Promise.all(loads.map((load) => load())));
  } else {
    for (const load of loads) results.push(await load());
  }
  const [requirements, schedules, attendance, documentation, appeals] = results;
  const dayKey = (batchId, studentId, date) => `${batchId}:${studentId}:${date}`;
  const recordKey = (row) => dayKey(row.teacher_batch_id, row.student_id, row.date);
  const attendanceDays = new Map(attendance.rows.map((row) => [recordKey(row), row]));
  const documentationDays = new Map(documentation.rows.map((row) => [recordKey(row), row]));
  const approvedAppeals = new Set(appeals.rows.map(recordKey));
  const recordedOnly = process.env.STUDENT_JOURNEY_RECORDED_HOURS_ONLY === 'true';

  return placements.map(({ user_id: userId, ...placement }) => {
    const schedule = schedules.get(placement.student_id)?.find((row) => row.teacher_batch_id === placement.batch_id);
    const { studentId: _, ...requirementSummary } = requirements.get(requirementPeriod(placement)).get(userId);
    const individualized = schedule?.required_target != null;
    const daily = Number(schedule?.daily_hours) || CREDITABLE_HOURS_PER_DAY;
    const dates = schedule?.attendance_dates ? schedule.attendance_dates.split(',') : [];
    const days = dates.map((date) => {
      const key = dayKey(placement.batch_id, placement.student_id, date);
      const record = date <= today ? attendanceDays.get(key) : null;
      const document = date <= today ? documentationDays.get(key) : null;
      const approved = approvedAppeals.has(key);
      const state = statusForDay(record, date, today, approved);
      const evidence = attendanceCredit(record, approved, schedule.day_hours?.[date] ?? daily, recordedOnly);
      const credit = state === 'complete' ? (recordedOnly && !individualized ? evidence.elapsed : evidence.credited) : 0;
      return {
        date, number: schedule.day_numbers[date], makeup: schedule.makeup_dates.includes(date),
        attendance: statusLabels[state], attendance_state: state, credited: credit,
        time_in: record?.check_in_time ?? null, time_out: record?.check_out_time ?? null,
        documentation: document?.status ?? (date > today ? 'Upcoming' : 'No submission'),
        documentation_done: document?.status === 'reviewed' || document?.status === 'graded',
        score: document?.teacher_score ?? null,
      };
    });
    const expectedDocs = individualized ? days.filter((day) => day.credited > 0 ||
      day.date >= today && ['upcoming', 'notstarted', 'in', 'incomplete'].includes(day.attendance_state)) : days;
    const localHours = roundHours(days.reduce((sum, day) => sum + day.credited, 0));
    const required = Number(schedule?.required_target ?? schedule?.period_hours) || 0;
    const credited = individualized ? schedule.period_earned_hours : localHours;
    return {
      ...placement, requirements: requirementSummary,
      hours: { credited, required, local: localHours, remaining: Math.max(0, roundHours(required - credited)) },
      attendance: { completed: days.filter((day) => day.attendance_state === 'complete').length, total: days.length },
      documentation: { completed: expectedDocs.filter((day) => day.documentation_done).length, total: expectedDocs.length },
      ...(detailed ? { days } : {}),
    };
  });
}

module.exports = { loadPlacementProgress };
