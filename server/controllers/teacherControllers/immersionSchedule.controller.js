// Read access to agreed deployment schedules and historical attendance days.
const pool = require('../../db/');
const { assertBatchAccess } = require('../../utils/batchAccess');
const { buildImmersionDateList: buildImmersionDayList, loadExcludedDates } = require('../../utils/immersionDays');
const { nowInManilaDateOnly } = require('../../utils/manilaDate');
const { planPlacementWorkdays } = require('../../services/studentPlacementHours');

async function getBatchScheduleForDate(teacherBatchId, targetDate) {
  const { rows: [schedule] } = await pool.query(
    `SELECT wis.* FROM deployment_requests dr
     JOIN teacher_batches tb ON tb.id = dr.teacher_batch_id AND tb.archived_at IS NULL
     JOIN work_immersion_schedules wis ON wis.teacher_batch_id = tb.id AND wis.supervisor_id = dr.supervisor_id
     WHERE dr.teacher_batch_id = $1 AND dr.workflow_version = 2 AND dr.status = 'approved'
       AND ((dr.confirmed_schedule->'dates') ? $2::text OR EXISTS (
         SELECT 1 FROM teacher_batch_students member JOIN students s ON s.id = member.student_id
         WHERE member.teacher_batch_id = tb.id AND s.archived_at IS NULL
           AND (member.deployment_started_on IS NULL OR $2::date >= member.deployment_started_on)
           AND (member.deployment_ended_on IS NULL OR $2::date < member.deployment_ended_on)
           AND $2::date = ANY(scheduled_makeup_dates(tb.id, member.student_id))
       ))`, [teacherBatchId, targetDate]);
  return schedule || null;
}

async function assertTeacherOwnsBatch(user, batchId) {
  const gate = await assertBatchAccess(user, batchId);
  if (!gate.ok) return { error: gate.denied.error, status: gate.denied.status };
  return { teacherId: gate.access.teacherId, access: gate.access };
}

// GET /api/attendance/teacher/batch/:batchId/schedules
const getBatchSchedules = async (req, res) => {
  try {
    const { batchId } = req.params;
    const own = await assertTeacherOwnsBatch(req.user, batchId);
    if (own.error) return res.status(own.status).json({ error: own.error });

    const schedulesResult = await pool.query(
      `SELECT wis.*, u.email AS supervisor_email,
              sv.first_name AS supervisor_first_name, sv.last_name AS supervisor_last_name,
              dr.confirmed_schedule->'dates' AS agreed_dates
       FROM work_immersion_schedules wis
       LEFT JOIN users u ON u.id = wis.supervisor_id
       LEFT JOIN supervisors sv ON sv.user_id = wis.supervisor_id
       LEFT JOIN deployment_requests dr ON dr.teacher_batch_id = wis.teacher_batch_id
         AND dr.workflow_version = 2 AND dr.status = 'approved'
        WHERE wis.teacher_batch_id = $1
       ORDER BY wis.supervisor_id NULLS FIRST, wis.id ASC`,
      [batchId]
    );

    const studentsResult = await pool.query(
      `SELECT s.id AS student_id, s.user_id, s.first_name, s.last_name, s.student_number, s.grade_level, s.track_strand, u.email,
              tb.supervisor_id
       FROM teacher_batch_students tbs
       JOIN students s ON s.id = tbs.student_id
       JOIN users u ON u.id = s.user_id
       JOIN teacher_batches tb ON tb.id = tbs.teacher_batch_id
       WHERE tbs.teacher_batch_id = $1
       ORDER BY s.last_name ASC, s.first_name ASC`,
      [batchId]
    );

    const supervisorsMap = new Map();
    for (const s of studentsResult.rows) {
      const supId = s.supervisor_id || 'batch';
      if (!supervisorsMap.has(supId)) {
        supervisorsMap.set(supId, {
          supervisor_id: s.supervisor_id,
          students: [],
        });
      }
      supervisorsMap.get(supId).students.push(s);
    }

    // Finalized deployments use the dates agreed by both parties. Legacy
    // schedules without an agreement retain their historical date calculation.
    const scheduleById = new Map();
    for (const row of schedulesResult.rows) {
      const { blocked } = Array.isArray(row.agreed_dates)
        ? { blocked: null }
        : await loadExcludedDates(batchId, row.supervisor_id);
      scheduleById.set(String(row.supervisor_id), {
        ...row,
        attendance_dates: Array.isArray(row.agreed_dates)
          ? row.agreed_dates.map(String)
          : buildImmersionDayList(row.start_date, row.duration_type, row.duration_value, { blockedDates: blocked }),
      });
    }

    const groups = Array.from(supervisorsMap.entries()).map(([supervisor_id, data]) => {
      const schedule = scheduleById.get(String(data.supervisor_id)) || null;
      return {
        supervisor_id: supervisor_id === 'batch' ? null : Number(supervisor_id),
        supervisor_name: schedule ? `${schedule.supervisor_first_name || ''} ${schedule.supervisor_last_name || ''}`.trim() || 'Batch' : 'Batch',
        students: data.students,
        schedule: schedule || null,
      };
    });

    res.json({ groups });
  } catch (err) {
    console.error('getBatchSchedules error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

async function getStudentSchedules(studentId, options) {
  return (await getStudentSchedulesByStudent([studentId], options)).get(Number(studentId)) || [];
}

async function getStudentSchedulesByStudent(studentIds, {
  includeHistoricalDays = false, db = pool, makeupBatchId = null, today = nowInManilaDateOnly(),
} = {}) {
  if (!studentIds.length) return new Map();
  const result = await db.query(
    `SELECT DISTINCT ON (tbs.student_id, tb.id) tbs.student_id, wis.id, tb.id AS teacher_batch_id, wis.supervisor_id, wis.duration_type,
            wis.duration_value, wis.start_date, wis.end_date, wis.created_by, wis.created_at, wis.updated_at,
            tb.batch_label, tbs.assigned_at, dr.id AS deployment_request_id, pi.name AS partner_name,
            dr.partner_institution_id, COALESCE(dr.immersion_period_id, tb.immersion_period_id) AS immersion_period_id,
            to_jsonb(tbs)->>'deployment_started_on' AS deployment_started_on,
            to_jsonb(tbs)->>'deployment_ended_on' AS deployment_ended_on,
            dr.confirmed_schedule->'dates' AS agreed_dates,
            scheduled_makeup_dates(tb.id, tbs.student_id)::text[] AS makeup_dates,
            (dr.confirmed_schedule->>'additional_workdays')::int AS additional_workdays,
            (dr.id IS NULL OR dr.status <> 'approved' OR tb.archived_at IS NOT NULL OR tbs.deployment_ended_on IS NOT NULL) AS historical,
            movement.transferred IS TRUE AS transferred,
            COALESCE(target.new_hours, movement.required_hours) AS required_target,
            ARRAY(SELECT sa.date::text FROM student_attendance sa WHERE sa.student_id = tbs.student_id AND sa.teacher_batch_id = tb.id
              UNION SELECT sdd.date::text FROM student_daily_documentation sdd
              WHERE sdd.student_id = tbs.student_id AND sdd.teacher_batch_id = tb.id) AS historical_days,
            to_jsonb(dr)->'confirmed_schedule'->>'daily_hours' AS daily_hours,
            COALESCE((to_jsonb(dr)->'confirmed_schedule'->>'required_hours')::int, ip.required_hours) AS period_hours,
            u.email AS supervisor_email,
            sv.first_name AS supervisor_first_name, sv.last_name AS supervisor_last_name
     FROM teacher_batch_students tbs
     JOIN teacher_batches tb ON tb.id = tbs.teacher_batch_id
     LEFT JOIN work_immersion_schedules wis ON wis.teacher_batch_id = tb.id
     LEFT JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND to_jsonb(dr)->>'workflow_version' = '2'
     LEFT JOIN immersion_periods ip ON ip.id = tb.immersion_period_id
     LEFT JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
     LEFT JOIN LATERAL (
       SELECT sha.new_hours FROM student_hours_adjustments sha
       WHERE sha.student_id = tbs.student_id AND sha.immersion_period_id = dr.immersion_period_id
       ORDER BY sha.id DESC LIMIT 1
     ) target ON true
     LEFT JOIN LATERAL (
       SELECT bool_or(r.from_deployment_request_id = dr.id) AS transferred,
         (array_agg(COALESCE(r.required_hours_at_transfer, (origin.confirmed_schedule->>'required_hours')::numeric,
           ip.required_hours) ORDER BY r.reviewed_at NULLS LAST, r.id))[1] AS required_hours
       FROM student_reassignment_requests r JOIN deployment_requests origin ON origin.id = r.from_deployment_request_id
       WHERE r.student_id = tbs.student_id AND r.status = 'approved' AND origin.immersion_period_id = dr.immersion_period_id
     ) movement ON true
     LEFT JOIN users u ON u.id = wis.supervisor_id
     LEFT JOIN supervisors sv ON sv.user_id = wis.supervisor_id
     WHERE tbs.student_id = ANY($1::int[])
     ORDER BY tbs.student_id, tb.id, (wis.supervisor_id IS NOT DISTINCT FROM tb.supervisor_id) DESC,
              (wis.supervisor_id IS NULL) DESC, wis.id DESC`,
    [studentIds]
  );

  const makeupPeriods = new Map();
  for (const row of result.rows) {
    if (row.makeup_dates.length || row.teacher_batch_id === makeupBatchId) {
      if (!makeupPeriods.has(row.student_id)) makeupPeriods.set(row.student_id, new Map());
      makeupPeriods.get(row.student_id).set(row.immersion_period_id, row.period_hours);
    }
  }
  const byStudent = new Map();
  for (const row of result.rows) {
    const makeupTarget = makeupPeriods.get(row.student_id)?.get(row.immersion_period_id);
    const requiredTarget = row.required_target ?? makeupTarget;
    const preserveEvidence = row.historical && !(row.transferred && row.deployment_ended_on > today);
    const agreed = row.agreed_dates || [];
    const regular = row.additional_workdays && row.required_target == null ? agreed.slice(0, -row.additional_workdays) : agreed;
    const workdays = [...new Set([...regular, ...row.makeup_dates])].sort();
    const dates = preserveEvidence ? row.historical_days.map(String).sort() : workdays;
    const assignedDates = dates.filter((date) =>
      (!row.deployment_started_on || date >= row.deployment_started_on) &&
      (!row.deployment_ended_on || date < row.deployment_ended_on));
    if (!assignedDates.length && requiredTarget == null) continue;
    const { student_id: studentId, ...schedule } = row;
    if (!byStudent.has(studentId)) byStudent.set(studentId, []);
    byStudent.get(studentId).push({
      ...schedule, required_target: requiredTarget, attendance_dates: assignedDates,
      day_numbers: Object.fromEntries(assignedDates.map((date) => [date, Math.max(1, workdays.indexOf(date) + 1)])),
    });
  }
  const personalized = [...byStudent].filter(([, schedules]) =>
    schedules.some((schedule) => schedule.required_target != null)).map(([studentId]) => studentId);
  const recordsByStudent = new Map();
  const appealsByStudent = new Map();
  if (personalized.length) {
    const attendance = await db.query(`SELECT student_id, teacher_batch_id, date, status, check_in_time, check_out_time
      FROM student_attendance WHERE student_id = ANY($1::int[])`, [personalized]);
    const appeals = await db.query(`SELECT student_id, teacher_batch_id, appeal_date AS date, status
      FROM attendance_appeals WHERE student_id = ANY($1::int[]) AND status = 'approved'`, [personalized]);
    for (const [rows, grouped] of [[attendance.rows, recordsByStudent], [appeals.rows, appealsByStudent]]) {
      for (const row of rows) {
        if (!grouped.has(row.student_id)) grouped.set(row.student_id, []);
        grouped.get(row.student_id).push(row);
      }
    }
  }
  const recordedOnly = process.env.STUDENT_JOURNEY_RECORDED_HOURS_ONLY === 'true';
  const personalizedIds = new Set(personalized);
  for (const [studentId, schedules] of byStudent) {
    const planned = personalizedIds.has(studentId)
      ? planPlacementWorkdays(schedules, recordsByStudent.get(studentId) || [], appealsByStudent.get(studentId) || [], today, recordedOnly)
      : schedules;
    byStudent.set(studentId, planned
      .filter((row) => includeHistoricalDays || !row.historical || row.transferred && row.deployment_ended_on > today)
      .map(({ historical_days, agreed_dates, attendance_dates, ...schedule }) => ({
        ...schedule, attendance_dates: attendance_dates.join(','),
        first_day_number: schedule.day_numbers[attendance_dates[0]] || 1,
      })));
  }
  return byStudent;
}

// GET /api/attendance/student/schedule
const getMySchedule = async (req, res) => {
  try {
    const studentUserId = req.user.id;
    const studentRow = await pool.query('SELECT id FROM students WHERE user_id = $1', [studentUserId]);
    if (!studentRow.rows.length) return res.status(404).json({ error: 'Student profile not found.' });
    const studentId = studentRow.rows[0].id;

    const schedules = await getStudentSchedules(studentId, { includeHistoricalDays: true });
    res.json({
      schedules: req.query.includeHistoricalDays === 'true'
        ? schedules
        : schedules.filter((row) => !row.historical || row.transferred),
    });
  } catch (err) {
    console.error('getMySchedule error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

module.exports = {
  getBatchScheduleForDate,
  getBatchSchedules,
  getMySchedule,
  getStudentSchedules,
  getStudentSchedulesByStudent,
};
