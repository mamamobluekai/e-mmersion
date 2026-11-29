const pool = require('../../db');
const { getStudentSchedulesByStudent } = require('../teacherControllers/immersionSchedule.controller');
const { attendanceCredit } = require('../../services/studentPlacementHours');
const { nowInManilaDateOnly } = require('../../utils/manilaDate');

async function getSupervisorDashboard(req, res) {
  try {
    const today = nowInManilaDateOnly();
    const { rows: roster } = await pool.query(`
      SELECT tb.id AS batch_id, tb.batch_label, pi.name AS partner_name,
        dr.confirmed_schedule->>'start' AS start_date, dr.confirmed_schedule->>'end' AS end_date,
        member.student_id, member.deployment_started_on, member.deployment_ended_on
      FROM deployment_requests dr
      JOIN teacher_batches tb ON tb.id = dr.teacher_batch_id AND tb.archived_at IS NULL
      JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
      LEFT JOIN (
        SELECT tbs.teacher_batch_id, tbs.student_id, tbs.deployment_started_on, tbs.deployment_ended_on
        FROM teacher_batch_students tbs JOIN students s ON s.id = tbs.student_id AND s.archived_at IS NULL
      ) member ON member.teacher_batch_id = tb.id
      WHERE dr.supervisor_id = $1 AND tb.supervisor_id = $1 AND dr.workflow_version = 2 AND dr.status = 'approved'
      ORDER BY tb.id DESC, member.student_id`, [req.user.id]);

    const batchIds = [...new Set(roster.map((row) => row.batch_id))];
    const studentIds = [...new Set(roster.map((row) => row.student_id).filter(Boolean))];
    const [schedules, attendance] = studentIds.length ? await Promise.all([
      getStudentSchedulesByStudent(studentIds, { includeHistoricalDays: true }),
      pool.query(`
        SELECT sa.student_id, sa.teacher_batch_id, sa.date, sa.status, sa.check_in_time, sa.check_out_time,
          EXISTS (SELECT 1 FROM attendance_appeals appeal
            WHERE appeal.student_id = sa.student_id AND appeal.teacher_batch_id = sa.teacher_batch_id
              AND appeal.appeal_date = sa.date AND appeal.status = 'approved') AS approved_appeal
        FROM student_attendance sa
        WHERE sa.teacher_batch_id = ANY($1::int[]) AND sa.student_id = ANY($2::int[]) AND sa.date <= $3`,
      [batchIds, studentIds, today]),
    ]) : [new Map(), { rows: [] }];

    const recordKey = (batchId, studentId, date) => `${batchId}:${studentId}:${date}`;
    const records = new Map(attendance.rows.map((row) => [recordKey(row.teacher_batch_id, row.student_id, row.date), row]));
    const batches = new Map();
    const activeStudents = new Set();
    const activeBatches = new Set();
    const todayAttendance = { scheduled: 0, completed: 0, checkedIn: 0 };

    for (const row of roster) {
      const { batch_id: batchId, student_id: studentId } = row;
      if (!batches.has(batchId)) {
        batches.set(batchId, { id: batchId, label: row.batch_label, partner_name: row.partner_name, days: {} });
      }
      if (!studentId) continue;
      const schedule = schedules.get(studentId)?.find((entry) => entry.teacher_batch_id === batchId);
      if (!schedule) continue;

      const endDate = [row.end_date, schedule.makeup_dates.at(-1)].filter(Boolean).sort().at(-1);
      if (row.start_date <= today && endDate >= today &&
          (!row.deployment_started_on || row.deployment_started_on <= today) &&
          (!row.deployment_ended_on || today < row.deployment_ended_on)) {
        activeStudents.add(studentId);
        activeBatches.add(batchId);
      }

      const { days } = batches.get(batchId);
      for (const date of schedule.attendance_dates.split(',').filter(Boolean)) {
        const day = days[date] ??= { scheduled: 0, completed: 0, checkedIn: 0, recorded: 0 };
        const record = records.get(recordKey(batchId, studentId, date));
        const { validated } = attendanceCredit(record, record?.approved_appeal, 0, false);
        const checkedIn = !validated && record?.status !== 'absent' && Boolean(record?.check_in_time) && !record?.check_out_time;
        day.scheduled += 1;
        day.completed += Number(validated);
        day.checkedIn += Number(checkedIn);
        day.recorded += Number(Boolean(record));
        if (date === today) {
          todayAttendance.scheduled += 1;
          todayAttendance.completed += Number(validated);
          todayAttendance.checkedIn += Number(checkedIn);
        }
      }
    }

    res.json({
      today,
      batches: [...batches.values()],
      overview: { activeBatches: activeBatches.size, activeStudents: activeStudents.size, todayAttendance },
    });
  } catch (err) {
    console.error('getSupervisorDashboard error:', err);
    res.status(500).json({ error: 'Unable to load the supervisor overview.' });
  }
}

module.exports = { getSupervisorDashboard };
