const { HOURS_PER_IMMERSION_DAY, isDayCompleted } = require('../utils/immersionDays');

const roundHours = (hours) => Math.round(hours * 100) / 100;
const makeupHoursToSchedule = (unscheduled, missed, covered) =>
  Math.max(0, roundHours(Math.min(unscheduled, missed - covered)));

function attendanceCredit(row, approvedAppeal, plannedHours, recordedOnly) {
  const elapsed = row?.check_in_time && row?.check_out_time
    ? Math.max(0, new Date(row.check_out_time) - new Date(row.check_in_time)) / 3600000 : 0;
  const validated = Boolean(row && !['absent', 'excused'].includes(row.status) &&
    (row.status === 'present' || (isDayCompleted(row) && elapsed > 0) || approvedAppeal));
  return {
    validated, elapsed: validated ? elapsed : 0,
    credited: validated ? (recordedOnly ? Math.min(elapsed, plannedHours) : plannedHours) : 0,
  };
}

function planPlacementWorkdays(schedules, attendance, appeals, today, recordedOnly) {
  const key = (row) => `${row.teacher_batch_id}:${row.date}`;
  const records = new Map(attendance.map((row) => [key(row), row]));
  const approvedAppeals = new Set(appeals.filter(({ status }) => status === 'approved').map(key));
  const credited = new Map();
  const attendanceGaps = new Map();
  return schedules.sort((a, b) => (a.attendance_dates[0] || '').localeCompare(b.attendance_dates[0] || '')).map((schedule) => {
    if (schedule.required_target == null) return schedule;
    const period = schedule.immersion_period_id;
    const daily = Number(schedule.daily_hours) || HOURS_PER_IMMERSION_DAY;
    let earned = credited.get(period) || 0;
    let plannedFuture = 0;
    const { missed = 0, covered = 0 } = attendanceGaps.get(period) || {};
    let missedHours = missed;
    let creditedMakeupHours = covered;
    let plannedMakeupHours = 0;
    const day_hours = {};
    const credited_dates = [];
    const attendance_dates = schedule.attendance_dates.filter((date) => {
      const dayKey = key({ ...schedule, date });
      const record = records.get(dayKey);
      const isMakeup = schedule.makeup_dates?.includes(date);
      const remaining = roundHours(Number(schedule.required_target) - earned - plannedFuture);
      const hours = Math.min(daily, Math.max(0, remaining));
      // Keep evidence even when a later curriculum change reduces the target.
      if (date <= today && (records.has(dayKey) || schedule.historical_days.includes(date))) {
        const creditLimit = isMakeup ? hours : daily;
        day_hours[date] = creditLimit;
        const { credited: credit, validated } = attendanceCredit(record, approvedAppeals.has(dayKey), creditLimit, recordedOnly);
        earned += credit;
        if (credit > 0) credited_dates.push(date);
        if (isMakeup) creditedMakeupHours += credit;
        const closed = date < today || record?.status === 'absent' || record?.status === 'excused';
        if (closed && !validated && !isMakeup) missedHours += creditLimit;
        if (!closed && !validated && !schedule.transferred) {
          plannedFuture += hours;
          if (isMakeup) plannedMakeupHours += hours;
        }
        return true;
      }
      if (hours <= 0 || schedule.transferred) return false;
      day_hours[date] = hours;
      if (date >= today) {
        plannedFuture += hours;
        if (isMakeup) plannedMakeupHours += hours;
      } else if (!isMakeup) missedHours += hours;
      return true;
    });
    credited.set(period, earned);
    attendanceGaps.set(period, { missed: missedHours, covered: creditedMakeupHours });
    const unscheduled_hours = Math.max(0, roundHours(Number(schedule.required_target) - earned - plannedFuture));
    return { ...schedule, attendance_dates, day_hours, credited_dates, unscheduled_hours, period_earned_hours: roundHours(earned),
      makeup_hours_to_schedule: makeupHoursToSchedule(unscheduled_hours, missedHours, creditedMakeupHours + plannedMakeupHours) };
  });
}

module.exports = { attendanceCredit, makeupHoursToSchedule, planPlacementWorkdays, roundHours };
