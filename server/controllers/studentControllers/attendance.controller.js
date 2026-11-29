// Student attendance actions: time in / time out, with GPS capture, gating,
// and real-time Socket.IO broadcasts. Scheduling is resolved in Asia/Manila.
const pool = require('../../db');
const { getIO, emitTrackingChange } = require('../../sockets');
const { resolveAttendanceState } = require('../teacherControllers/attendanceSettings.controller');
const { getBatchScheduleForDate, getStudentSchedules } = require('../teacherControllers/immersionSchedule.controller');
const {
  createNotification,
  getBatchTeacherUserId,
} = require('../../services/notification.service');

// Find the currently assigned batch using the student's profile ID.
//
// A student can be linked to more than one teacher batch. This previously picked
// whichever row was inserted most recently (`ORDER BY assigned_at DESC LIMIT 1`),
// which is arbitrary: the student's Day 1 / Day 2 list comes from the batch that
// has a work immersion schedule covering today, but the attendance window was read
// from a different batch that was merely linked more recently. The result was a
// day card showing the supervisor's schedule alongside another batch's default
// 8:00 AM / 5:00 PM window, so the supervisor's saved hours never appeared.
//
// Prefer the batch whose immersion schedule actually covers today, and only fall
// back to the most recent assignment when no schedule is active.
async function getActiveBatch(userId, date = todayInTimezone()) {
  const r = await pool.query(
    `SELECT tbs.teacher_batch_id, tb.teacher_id, to_jsonb(tbs)->>'deployment_started_on' AS deployment_started_on,
            true AS partner_managed,
            (((dr.confirmed_schedule->'dates') ? ($2::date)::text OR $2::date = ANY(scheduled_makeup_dates(tb.id, s.id)))
                AND (to_jsonb(tbs)->>'deployment_started_on' IS NULL OR
                  $2::date >= (to_jsonb(tbs)->>'deployment_started_on')::date)
            ) AS has_active_schedule
     FROM teacher_batch_students tbs
     JOIN students s ON s.id = tbs.student_id
     JOIN teacher_batches tb ON tb.id = tbs.teacher_batch_id
     JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
     WHERE s.user_id = $1 AND (to_jsonb(tbs)->>'deployment_ended_on' IS NULL OR
         $2::date < (to_jsonb(tbs)->>'deployment_ended_on')::date AND
         $2::date >= (to_jsonb(tbs)->>'deployment_started_on')::date)
       AND tb.archived_at IS NULL
     ORDER BY has_active_schedule DESC, tbs.assigned_at DESC, tbs.id DESC
     LIMIT 1`,
    [userId, date]
  );
  return r.rows[0] || null;
}

async function getStudentRow(userId) {
  const r = await pool.query(
    'SELECT id, first_name, last_name, student_number FROM students WHERE user_id = $1',
    [userId]
  );
  return r.rows[0];
}

function studentName(s) {
  return `${s.first_name} ${s.last_name}`.trim();
}

function todayInTimezone(timezone = 'Asia/Manila') {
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

// Record a GPS snapshot for an attendance event.
async function logGps(client, { student, teacherBatchId, attendanceId, eventType, latitude, longitude, accuracy }) {
  if (latitude == null || longitude == null) return;
  await client.query(
    `INSERT INTO gps_logs (student_id, teacher_batch_id, attendance_id, event_type, latitude, longitude, accuracy, student_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [student.id, teacherBatchId, attendanceId, eventType, latitude, longitude, accuracy, studentName(student)]
  );
}

// Render one window boundary as 12-hour time, e.g. '19:30:00' -> '7:30 PM'.
function formatWindowTime(value) {
  const [h, m] = String(value || '').split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${period}`;
}

// Build the "The Time In window is 7:30 PM - 8:00 PM." sentence from the batch's
// REAL saved config. These messages used to hardcode 8:00 AM / 5:00 PM, so any
// supervisor who set different hours was told the wrong window on every
// rejected time in / time out.
function windowSentence(state, type) {
  const w = type === 'time_in' ? state?.schedule?.time_in : state?.schedule?.time_out;
  const open = formatWindowTime(w?.open);
  const close = formatWindowTime(w?.close);
  if (!open || !close) return '';
  const label = type === 'time_in' ? 'Time In' : 'Time Out';
  return ` The ${label} window is ${open} \u2013 ${close}.`;
}

// Verify the window for a given type is open right now.
// The schedule is authoritative: it opens and closes automatically from the
// window times the supervisor saved for this batch.
function assertTypeOpen(state, type) {
  if (!state || !state.attendance_open) {
    const err = new Error(
      `${type === 'time_in' ? 'Time In' : 'Time Out'} is closed right now.${windowSentence(state, type)} Attendance opens and closes automatically on the schedule set for your batch.`
    );
    err.status = 403;
    throw err;
  }
  if (!state.manual_open && state.active_type && state.active_type !== type) {
    const err = new Error(
      `${type === 'time_in' ? 'Time In' : 'Time Out'} is not open yet.${windowSentence(state, type)}`
    );
    err.status = 403;
    throw err;
  }
  return state;
}

async function hasStudentWorkday(studentId, teacherBatchId, date) {
  const schedules = await getStudentSchedules(studentId, { today: date });
  return schedules.some((schedule) => schedule.teacher_batch_id === teacherBatchId &&
    schedule.attendance_dates.split(',').includes(date));
}

async function assertDateInSchedule(studentId, teacherBatchId, dateStr) {
  const schedule = await hasStudentWorkday(studentId, teacherBatchId, dateStr);
  if (!schedule) {
    const err = new Error('Today is not within the work immersion schedule. Attendance is not allowed on this date.');
    err.status = 403;
    throw err;
  }
}

// POST /api/attendance/check-in  { latitude, longitude, accuracy }
exports.checkIn = async (req, res) => {
  const userId = req.user.id;
  const { latitude, longitude } = req.body;
  const accuracy = req.body.accuracy == null ? null : Math.round(req.body.accuracy);

  if (latitude == null || longitude == null) {
    return res.status(400).json({ message: 'Location is required to time in.' });
  }

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    const student = await getStudentRow(userId);
    if (!student) return res.status(404).json({ message: 'Student profile not found.' });

    const attendanceDate = todayInTimezone();
    const batch = await getActiveBatch(userId, attendanceDate);
    if (!batch) return res.status(400).json({ message: 'You are not assigned to a batch yet.' });

    if (batch.deployment_started_on && attendanceDate < batch.deployment_started_on) {
      return res.status(409).json({ message: 'Your attendance opens on your first assigned workday.' });
    }
    const state = await resolveAttendanceState(batch.teacher_batch_id);
    if (batch.partner_managed || !state.manual_open) {
      await assertDateInSchedule(student.id, batch.teacher_batch_id, attendanceDate);
    }
    assertTypeOpen(state, 'time_in');

    await client.query('BEGIN');
    transactionOpen = true;

    const attendanceRes = await client.query(
      `INSERT INTO student_attendance
        (student_id, teacher_batch_id, date, status, check_in_time, check_in_lat, check_in_lng, check_in_accuracy)
       VALUES ($1, $2, $3, 'checked_in', CURRENT_TIMESTAMP, $4, $5, $6)
       ON CONFLICT (student_id, date)
       DO UPDATE SET status = 'checked_in',
         check_in_time = CURRENT_TIMESTAMP,
         check_in_lat = EXCLUDED.check_in_lat,
         check_in_lng = EXCLUDED.check_in_lng,
         check_in_accuracy = EXCLUDED.check_in_accuracy,
         check_out_time = NULL,
         updated_at = CURRENT_TIMESTAMP
       WHERE student_attendance.teacher_batch_id = EXCLUDED.teacher_batch_id
         AND student_attendance.check_in_time IS NULL AND student_attendance.check_out_time IS NULL
         AND student_attendance.status NOT IN ('present', 'excused')
       RETURNING *`,
      [student.id, batch.teacher_batch_id, attendanceDate, latitude, longitude, accuracy]
    );
    const attendance = attendanceRes.rows[0];
    if (!attendance) return res.status(409).json({ message: 'An attendance record already exists for today.' });

    await client.query(
      `INSERT INTO student_locations (student_id, attendance_id, latitude, longitude, accuracy)
       VALUES ($1, $2, $3, $4, $5)`,
      [student.id, attendance.id, latitude, longitude, accuracy]
    );

    await logGps(client, {
      student, teacherBatchId: batch.teacher_batch_id, attendanceId: attendance.id,
      eventType: 'check_in', latitude, longitude, accuracy,
    });
    await client.query('COMMIT');
    transactionOpen = false;

    emitTrackingChange(batch.teacher_batch_id);

    const teacherUserId = await getBatchTeacherUserId(batch.teacher_batch_id).catch(() => null);
    void createNotification({
      userId,
      title: 'Time-in recorded',
      message: 'Your time-in and location were recorded successfully.',
      type: 'attendance',
      category: 'attendance',
      actionUrl: '/dashboard/student/attendance',
      entityType: 'attendance',
      entityId: attendance.id,
      eventKey: `attendance-check-in:${attendance.id}:student`,
    }).catch((err) => console.error('Student time-in notification failed:', err.message));
    void createNotification({
      userId: teacherUserId,
      title: 'Student timed in',
      message: `${studentName(student)} has timed in and is sharing their location.`,
      type: 'attendance',
      category: 'attendance',
      actionUrl: '/dashboard/teacher/live-map',
      relatedUserId: userId,
      entityType: 'attendance',
      entityId: attendance.id,
      eventKey: `attendance-check-in:${attendance.id}:teacher`,
    }).catch((err) => console.error('Teacher time-in notification failed:', err.message));

    res.status(200).json({
      message: 'Timed in successfully. Your location is now shared with your teacher.',
      attendance, teacherBatchId: batch.teacher_batch_id,
    });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    console.error('checkIn error:', err);
    res.status(500).json({ message: 'Failed to time in.' });
  } finally {
    if (transactionOpen) await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
};

// POST /api/attendance/check-out  { latitude, longitude, accuracy }
exports.checkOut = async (req, res) => {
  const userId = req.user.id;
  const { latitude, longitude } = req.body;
  const accuracy = req.body.accuracy == null ? null : Math.round(req.body.accuracy);

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    const student = await getStudentRow(userId);
    if (!student) return res.status(404).json({ message: 'Student profile not found.' });

    const attendanceDate = todayInTimezone();
    const batch = await getActiveBatch(userId, attendanceDate);
    if (!batch) return res.status(400).json({ message: 'You are not assigned to a batch yet.' });

    if (batch.deployment_started_on && attendanceDate < batch.deployment_started_on) {
      return res.status(409).json({ message: 'Your attendance opens on your first assigned workday.' });
    }
    const state = await resolveAttendanceState(batch.teacher_batch_id);
    if (batch.partner_managed || !state.manual_open) {
      await assertDateInSchedule(student.id, batch.teacher_batch_id, attendanceDate);
    }
    assertTypeOpen(state, 'time_out');
    await client.query('BEGIN');
    transactionOpen = true;

    const attendanceRes = await client.query(
      `UPDATE student_attendance
       SET status = 'checked_out',
           check_out_time = CURRENT_TIMESTAMP,
           check_out_lat = $2,
           check_out_lng = $3,
           check_out_accuracy = $4,
           updated_at = CURRENT_TIMESTAMP
       WHERE student_id = $1 AND date = $5 AND teacher_batch_id = $6
         AND check_in_time IS NOT NULL AND check_out_time IS NULL AND status NOT IN ('absent', 'excused')
       RETURNING *`,
      [student.id, latitude, longitude, accuracy, attendanceDate, batch.teacher_batch_id]
    );
    const attendance = attendanceRes.rows[0];
    if (!attendance) {
      const { rows: [record] } = await client.query(
        'SELECT check_out_time FROM student_attendance WHERE student_id = $1 AND date = $2 AND teacher_batch_id = $3',
        [student.id, attendanceDate, batch.teacher_batch_id]
      );
      if (record?.check_out_time) return res.status(409).json({ message: 'You have already timed out today.' });
      return res.status(400).json({ message: 'Time In is required before you can Time Out.' });
    }

    await logGps(client, {
      student, teacherBatchId: batch.teacher_batch_id, attendanceId: attendance.id,
      eventType: 'check_out', latitude, longitude, accuracy,
    });
    await client.query('COMMIT');
    transactionOpen = false;

    emitTrackingChange(batch.teacher_batch_id);

    const teacherUserId = await getBatchTeacherUserId(batch.teacher_batch_id).catch(() => null);
    void createNotification({
      userId: teacherUserId,
      title: 'Student timed out',
      message: `${studentName(student)} has timed out for today.`,
      type: 'attendance',
      category: 'attendance',
      actionUrl: '/dashboard/teacher/attendance',
      relatedUserId: userId,
      entityType: 'attendance',
      entityId: attendance.id,
      eventKey: `attendance-check-out:${attendance.id}:teacher`,
    }).catch((err) => console.error('Teacher time-out notification failed:', err.message));

    res.status(200).json({ message: 'Timed out successfully. Location sharing stopped.', attendance });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    console.error('checkOut error:', err);
    res.status(500).json({ message: 'Failed to time out.' });
  } finally {
    if (transactionOpen) await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
};

// POST /api/attendance/location-issue  { issueType }
exports.reportLocationIssue = async (req, res) => {
  const userId = req.user.id;
  const { issueType } = req.body;
  const validTypes = ['permission_denied', 'position_unavailable', 'timeout', 'unsupported'];
  if (!validTypes.includes(issueType)) return res.status(400).json({ message: 'Invalid issue type.' });

  try {
    const student = await getStudentRow(userId);
    if (!student) return res.status(404).json({ message: 'Student profile not found.' });
    const batch = await getActiveBatch(userId);
    if (!batch) return res.status(400).json({ message: 'You are not assigned to a batch yet.' });

    getIO().to(`batch:${batch.teacher_batch_id}`).emit('student:location_issue', {
      studentId: student.id,
      firstName: student.first_name, lastName: student.last_name,
      issueType, reportedAt: new Date().toISOString(),
    });
    res.status(200).json({ message: 'Issue reported.' });
  } catch (err) {
    console.error('reportLocationIssue error:', err);
    res.status(500).json({ message: 'Failed to report location issue.' });
  }
};

// GET /api/attendance/student/status  -> phase + open state + schedule + today record
exports.getStudentAttendanceAccess = async (req, res) => {
  const userId = req.user.id;
  try {
    const student = await getStudentRow(userId);
    if (!student) return res.status(404).json({ message: 'Student profile not found.' });
    const today = todayInTimezone();
    const batch = await getActiveBatch(userId, today);
    if (!batch) return res.json({ assigned: false, attendance_open: false, date: today });

    const state = await resolveAttendanceState(batch.teacher_batch_id);

    // Always anchor "today" to Asia/Manila regardless of any per-batch timezone
    // override on attendance_config. Using a non-Manila TZ here has caused the
    // returned `date` to be off by one day, which in turn caused submitted
    // appeals to be saved with the wrong date. Manila is the system-wide TZ.
    const schedule = await hasStudentWorkday(student.id, batch.teacher_batch_id, today)
      ? await getBatchScheduleForDate(batch.teacher_batch_id, today) : null;

    const rec = await pool.query(
      `SELECT id, student_id, status, check_in_time, check_out_time, appeal_time_in_id, appeal_time_out_id
       FROM student_attendance WHERE student_id = $1 AND date = $2 AND teacher_batch_id = $3`,
      [student.id, today, batch.teacher_batch_id]
    );

    res.json({
      assigned: true,
      teacherBatchId: batch.teacher_batch_id,
      teacherId: batch.teacher_id,
      studentId: student.id,
      studentNumber: student.student_number,
      date: today,
      in_schedule: !!schedule,
      active_schedule: schedule || null,
      ...state,
      today: rec.rows[0] || null,
    });
  } catch (err) {
    console.error('getStudentAttendanceAccess error:', err);
    res.status(500).json({ message: 'Failed to fetch attendance access.' });
  }
};

// GET /api/attendance/today
exports.getTodayStatus = async (req, res) => {
  const userId = req.user.id;
  try {
    const result = await pool.query(
      `SELECT sa.* FROM student_attendance sa
       JOIN students s ON s.id = sa.student_id
       WHERE s.user_id = $1 AND sa.date = CURRENT_DATE`,
      [userId]
    );
    res.json(result.rows[0] || { status: 'not_checked_in' });
  } catch (err) {
    console.error('getTodayStatus error:', err);
    res.status(500).json({ message: 'Failed to fetch attendance status.' });
  }
};

// GET /api/attendance/student/records -> all attendance records for the logged-in student
exports.getMyAttendanceRecords = async (req, res) => {
  const userId = req.user.id;
  try {
    const result = await pool.query(
      `SELECT sa.id, sa.teacher_batch_id, sa.date, sa.status,
              sa.check_in_time, sa.check_out_time
       FROM student_attendance sa
       JOIN students s ON s.id = sa.student_id
       WHERE s.user_id = $1
       ORDER BY sa.date DESC`,
      [userId]
    );
    res.json({ records: result.rows });
  } catch (err) {
    console.error('getMyAttendanceRecords error:', err);
    res.status(500).json({ message: 'Failed to fetch attendance records.' });
  }
};
