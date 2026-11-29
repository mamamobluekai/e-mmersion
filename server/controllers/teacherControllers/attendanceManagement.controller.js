// Teacher-facing attendance management: records, statistics, and appeals.
// The SUPERVISOR (who owns attendance scheduling) plus the assigned teacher
// and the batch coordinator may view records, reports, stats, and appeals.
const pool = require('../../db/');
const { createNotification, getStudentUserId } = require('../../services/notification.service');
const { assertBatchAccess, resolveBatchAccess } = require('../../utils/batchAccess');
const { buildImmersionDateList, loadExcludedDates } = require('../../utils/immersionDays');
const { verificationStatus } = require('../../services/supervisorAttendance.service');
const { sendSpreadsheetExport } = require('../../services/spreadsheetExport.service');

const TZ = 'Asia/Manila';

function nowLocalDate(timezone = TZ) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  return `${map.year}-${map.month}-${map.day}`;
}

async function ensureAppealDateColumn(client = pool) {
  await client.query(`ALTER TABLE attendance_appeals ADD COLUMN IF NOT EXISTS appeal_date DATE DEFAULT CURRENT_DATE`);
}

// Format a DATE column from node-postgres as a stable YYYY-MM-DD string.
// node-postgres returns DATE columns as JS Date objects anchored to UTC
// midnight; serializing them as JSON would otherwise produce an ISO
// timestamp in UTC, and clients in other timezones would substring(0, 10)
// and end up on the wrong calendar day. We use the date's UTC components
// (the calendar day the DB actually stored) so the wire format is
// timezone-independent.
function formatDateOnly(value) {
  if (value == null) return null;
  if (value instanceof Date) {
    return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(value.getUTCDate()).padStart(2, '0')}`;
  }
  return String(value).slice(0, 10);
}

function formatAppealDates(appeal) {
  if (!appeal) return appeal;
  return { ...appeal, appeal_date: formatDateOnly(appeal.appeal_date) };
}

// Immersion day generation is shared (server/utils/immersionDays.js) so the
// teacher report counts the same days as the supervisor and student views,
// skipping weekends, Philippine holidays and supervisor-blocked dates.

// Ensure the requesting user may access the batch (teacher, supervisor, or coordinator).
async function assertOwnsBatch(user, batchId) {
  const gate = await assertBatchAccess(user, batchId);
  if (!gate.ok) return { error: gate.denied.error, status: gate.denied.status };
  return { teacherId: gate.access.teacherId, access: gate.access };
}

// GET /api/attendance/teacher/batch/:batchId/records?date=YYYY-MM-DD
const getBatchRecords = async (req, res) => {
  try {
    await ensureAppealDateColumn();
    const { batchId } = req.params;
    const date = req.query.date || nowLocalDate();
    const own = await assertOwnsBatch(req.user, batchId);
    if (own.error) return res.status(own.status).json({ error: own.error });

    const result = await pool.query(
      `SELECT sa.id, sa.student_id, sa.date, sa.status,
              sa.check_in_time, sa.check_in_lat, sa.check_in_lng, sa.check_in_accuracy,
              sa.check_out_time, sa.check_out_lat, sa.check_out_lng, sa.check_out_accuracy,
              sa.appeal_time_in_id, sa.appeal_time_out_id,
              s.first_name, s.last_name, s.student_number, s.grade_level, s.track_strand,
              s.photo_url, u.email
       FROM student_attendance sa
       JOIN students s ON s.id = sa.student_id
       JOIN users u ON u.id = s.user_id
       WHERE sa.teacher_batch_id = $1 AND sa.date = $2
       ORDER BY s.last_name ASC, s.first_name ASC`,
      [batchId, date]
    );
    res.json({ date, records: result.rows });
  } catch (err) {
    console.error('getBatchRecords error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

// GET /api/attendance/teacher/batch/:batchId/report
// Returns every scheduled immersion date and every enrolled student, including
// absent students who do not yet have an attendance row.
const getBatchAttendanceReport = async (req, res, exportReport = false) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const { batchId } = req.params;
    if (!/^\d+$/.test(batchId) || Number(batchId) < 1 || Number(batchId) > 2147483647) {
      return res.status(400).json({ error: 'Choose a valid deployment.' });
    }
    const own = await assertOwnsBatch(req.user, batchId);
    if (own.error) return res.status(own.status).json({ error: own.error });

    const agreedDates = own.access.batch.confirmed_schedule?.dates;
    let dates;
    if (Array.isArray(agreedDates)) {
      const { rows: [makeup] } = await pool.query('SELECT scheduled_makeup_dates($1)::text[] AS dates', [batchId]);
      dates = [...new Set([...agreedDates, ...makeup.dates])].sort();
    } else {
      const { rows: schedules } = await pool.query(
        `SELECT start_date, duration_type, duration_value
         FROM work_immersion_schedules WHERE teacher_batch_id = $1`, [batchId]
      );
      const { blocked } = await loadExcludedDates(batchId, null);
      dates = [...new Set(schedules.flatMap((schedule) =>
        buildImmersionDateList(schedule.start_date, schedule.duration_type, schedule.duration_value, { blockedDates: blocked })
      ))].sort();
    }

    const today = nowLocalDate();
    if (dates.length === 0) return exportReport ? res.status(400).json({ error: 'There are no attendance records to export.' })
      : res.json({ today, dates: [], records: [] });

    const result = await pool.query(
      `SELECT d.date,
              s.id AS student_id, s.first_name, s.last_name, s.student_number,
              s.grade_level, s.track_strand, s.photo_url,
              sa.id AS attendance_id, sa.status,
              sa.check_in_time, sa.check_out_time,
              sa.appeal_time_in_id, sa.appeal_time_out_id,
              sa.supervisor_verified_at,
              EXISTS (SELECT 1 FROM attendance_appeals appeal WHERE appeal.id IN (sa.appeal_time_in_id, sa.appeal_time_out_id)
                AND appeal.status = 'approved') AS approved_appeal,
              d.date = ANY(scheduled_makeup_dates(tbs.teacher_batch_id, tbs.student_id)) AS is_makeup
       FROM unnest($2::date[]) AS d(date)
       JOIN teacher_batch_students tbs ON tbs.teacher_batch_id = $1
         AND (tbs.deployment_started_on IS NULL OR d.date >= tbs.deployment_started_on)
         AND (tbs.deployment_ended_on IS NULL OR d.date < tbs.deployment_ended_on)
         AND (d.date = ANY($3::date[]) OR d.date = ANY(scheduled_makeup_dates(tbs.teacher_batch_id, tbs.student_id)))
       JOIN students s ON s.id = tbs.student_id
       LEFT JOIN student_attendance sa
         ON sa.student_id = s.id
        AND sa.teacher_batch_id = $1
        AND sa.date = d.date
       WHERE s.archived_at IS NULL OR sa.id IS NOT NULL
       ORDER BY s.last_name, s.first_name, d.date`,
      [batchId, dates, agreedDates || dates]
    );

    const visibleDates = new Set([...(agreedDates || dates), ...result.rows.map(({ date }) => date)]);
    const reportDates = dates.filter((date) => visibleDates.has(date));
    const records = result.rows.map(({ approved_appeal, ...record }) => ({ ...record,
      attendance_label: verificationStatus({ ...record, approved_appeal }, today),
    }));
    if (exportReport) {
      if (!records.length) return res.status(400).json({ error: 'There are no attendance records to export.' });
      const students = new Map();
      for (const record of records) {
        if (!students.has(record.student_id)) students.set(record.student_id, { ...record, days: new Map() });
        students.get(record.student_id).days.set(record.date, record.attendance_label + (record.is_makeup ? ' (Make-up)' : ''));
      }
      return sendSpreadsheetExport(res, { sheetName: 'Scheduled Attendance', filename: 'scheduled-attendance', columns: [
        ['Deployment', 29, () => own.access.batch.batch_label],
        ['Student', 32, (student) => `${student.first_name} ${student.last_name}`],
        ['Student ID', 18, (student) => student.student_number],
        ['Grade / Strand', 20, (student) => [student.grade_level, student.track_strand].filter(Boolean).join(' / ')],
        ...reportDates.map((date) => [date, 34, (student) => student.days.get(date) ?? 'Not assigned']),
      ] }, [...students.values()], req.query.format);
    }
    res.json({
      today,
      dates: reportDates,
      records,
    });
  } catch (err) {
    console.error('getBatchAttendanceReport error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

// GET /api/attendance/teacher/batch/:batchId/stats?date=YYYY-MM-DD
const getBatchStats = async (req, res) => {
  try {
    const { batchId } = req.params;
    const date = req.query.date || nowLocalDate();
    const own = await assertOwnsBatch(req.user, batchId);
    if (own.error) return res.status(own.status).json({ error: own.error });

    const total = await pool.query(
      'SELECT COUNT(*)::int AS n FROM teacher_batch_students WHERE teacher_batch_id = $1',
      [batchId]
    );
    const timedIn = await pool.query(
      `SELECT COUNT(*)::int AS n FROM student_attendance
       WHERE teacher_batch_id = $1 AND date = $2
         AND (check_in_time IS NOT NULL OR status = 'present')`,
      [batchId, date]
    );
    const timedOut = await pool.query(
      `SELECT COUNT(*)::int AS n FROM student_attendance
       WHERE teacher_batch_id = $1 AND date = $2
         AND (check_out_time IS NOT NULL OR status = 'present')`,
      [batchId, date]
    );
    const pendingAppeals = await pool.query(
      `SELECT COUNT(*)::int AS n FROM attendance_appeals a
       JOIN teacher_batches tb ON tb.id = a.teacher_batch_id
       JOIN teachers t ON t.id = tb.teacher_id
       WHERE tb.id = $1 AND a.status = 'pending'`,
      [batchId]
    );

    res.json({
      date,
      total_students: total.rows[0].n,
      timed_in: timedIn.rows[0].n,
      timed_out: timedOut.rows[0].n,
      pending_appeals: pendingAppeals.rows[0].n,
      timed_in_rate: total.rows[0].n ? Math.round((timedIn.rows[0].n / total.rows[0].n) * 100) : 0,
      timed_out_rate: total.rows[0].n ? Math.round((timedOut.rows[0].n / total.rows[0].n) * 100) : 0,
    });
  } catch (err) {
    console.error('getBatchStats error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

// GET /api/attendance/teacher/batch/:batchId/appeals?status=pending
const getBatchAppeals = async (req, res) => {
  try {
    const { batchId } = req.params;
    const status = req.query.status;
    const own = await assertOwnsBatch(req.user, batchId);
    if (own.error) return res.status(own.status).json({ error: own.error });

    const params = [batchId];
    let statusSql = '';
    if (status && ['pending', 'approved', 'rejected'].includes(status)) {
      statusSql = ' AND a.status = $2';
      params.push(status);
    }
    const result = await pool.query(
      `SELECT a.*, s.first_name, s.last_name, s.student_number, s.grade_level, s.track_strand,
              s.photo_url, u.email
       FROM attendance_appeals a
       JOIN students s ON s.id = a.student_id
       JOIN users u ON u.id = s.user_id
       WHERE a.teacher_batch_id = $1 ${statusSql}
       ORDER BY a.created_at DESC`,
      params
    );
    const appeals = result.rows.map(formatAppealDates);
    res.json({ appeals });
  } catch (err) {
    console.error('getBatchAppeals error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

// POST /api/attendance/teacher/appeals/:appealId/review  { status, comment }
const reviewAppeal = async (req, res) => {
  const client = await pool.connect();
  try {
    await ensureAppealDateColumn(client);
    const { appealId } = req.params;
    const { status, comment } = req.body || {};
    if (!/^\d+$/.test(appealId) || Number(appealId) <= 0 || Number(appealId) > 2147483647) {
      return res.status(400).json({ error: 'Select a valid attendance appeal.' });
    }
    if (!['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'status must be approved or rejected.' });
    }

    const appeal = await client.query(
      `SELECT a.*, tb.teacher_id FROM attendance_appeals a
       JOIN teacher_batches tb ON tb.id = a.teacher_batch_id
       WHERE a.id = $1`,
      [appealId]
    );
    if (appeal.rows.length === 0) return res.status(404).json({ error: 'Appeal not found.' });

    const row = appeal.rows[0];

    const access = await resolveBatchAccess(req.user, row.teacher_batch_id);
    const mayReview = access.batch && !access.batch.archived_at && (access.isTeacher || access.isSupervisor || access.isCoordinator);
    if (!mayReview) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    const agreement = access.batch?.confirmed_schedule;
    if (status === 'approved' && agreement && !agreement.dates?.includes(row.appeal_date)) {
      const { rows: [makeup] } = await client.query(
        'SELECT $3::date = ANY(scheduled_makeup_dates($1, $2)) AS allowed', [row.teacher_batch_id, row.student_id, row.appeal_date]);
      if (!makeup.allowed) return res.status(409).json({ error: 'The appeal date must be an agreed workday.' });
    }

    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE attendance_appeals
       SET status = $1, teacher_comment = $2, reviewed_by = $3, reviewed_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $4 AND status = 'pending'
       RETURNING *`,
      [status, comment || null, req.user.id, appealId]
    );
    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'This appeal has already been reviewed. Refresh attendance to see the decision.' });
    }

    // If approved, the appealed event counts as present for that student.
    // - The appeal id is written to the column that matches the appeal, so a
    //   time-out approval never masquerades as a time-in approval on the record
    //   (previously both columns were stamped with the same id).
    // - Status becomes 'present' so the day reads as covered in the grid.
    // - Existing check_in / check_out timestamps are kept: no timestamps are
    //   ever fabricated, so a fully absent day just flips absent -> present.
    if (status === 'approved') {
      const appealDate = row.appeal_date || nowLocalDate();
      const isTimeOut = row.attendance_type === 'time_out';
      const inIdSql = isTimeOut ? 'NULL::int' : '$5';
      const outIdSql = isTimeOut ? '$5' : 'NULL::int';
      const applied = await client.query(
        `INSERT INTO student_attendance
          (student_id, teacher_batch_id, date, status, appeal_time_in_id, appeal_time_out_id)
         VALUES ($1, $2, $3, $4, ${inIdSql}, ${outIdSql})
         ON CONFLICT (student_id, date) DO UPDATE SET
           status = EXCLUDED.status,
           appeal_time_in_id = COALESCE(student_attendance.appeal_time_in_id, EXCLUDED.appeal_time_in_id),
           appeal_time_out_id = COALESCE(student_attendance.appeal_time_out_id, EXCLUDED.appeal_time_out_id),
           updated_at = CURRENT_TIMESTAMP
         WHERE student_attendance.teacher_batch_id = EXCLUDED.teacher_batch_id`,
        [row.student_id, row.teacher_batch_id, appealDate, 'present', appealId]
      );

      if (!applied.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'This date already has attendance for another deployment.' });
      }
    }

    await client.query('COMMIT');

    const studentUserId = await getStudentUserId(row.student_id);
    void createNotification({
      userId: studentUserId,
      title: `Attendance appeal ${status}`,
      message: `Your ${row.attendance_type.replace('_', ' ')} attendance appeal was ${status}.`,
      type: 'appeal',
      category: 'attendance',
      priority: 'high',
      actionUrl: '/dashboard/student/attendance',
      relatedUserId: req.user.id,
      entityType: 'attendance_appeal',
      entityId: Number(appealId),
      eventKey: `attendance-appeal:${appealId}:${status}`,
    }).catch((notificationError) => console.error('Appeal decision notification failed:', notificationError.message));

    res.json({ appeal: formatAppealDates(updated.rows[0]), message: `Appeal ${status}.` });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23514') return res.status(409).json({ error: 'Attendance must belong to an agreed workday for this student.' });
    console.error('reviewAppeal error:', err);
    res.status(500).json({ error: 'Server error.' });
  } finally {
    client.release();
  }
};

module.exports = {
  getBatchRecords,
  getBatchAttendanceReport,
  getBatchStats,
  getBatchAppeals,
  reviewAppeal,
};
