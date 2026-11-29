// Student-facing attendance appeals.
const multer = require('multer');

const streamifier = require('streamifier');
const cloudinary = require('../../db/cloudinary');
const pool = require('../../db');
const { getIO } = require('../../sockets');
const { nowInManilaDateOnly, isValidManilaDate } = require('../../utils/manilaDate');
const { getStudentSchedules } = require('../teacherControllers/immersionSchedule.controller');
const { resolveAttendanceState, nowInTz } = require('../teacherControllers/attendanceSettings.controller');

// Render a stored 'HH:MM[:SS]' window time for a user-facing message.
function formatWindowTime(value) {
  if (!value) return '';
  const m = String(value).match(/^(\d{1,2}):(\d{2})/);
  if (!m) return '';
  let hour = Number(m[1]);
  const minute = m[2];
  const suffix = hour >= 12 ? 'PM' : 'AM';
  hour = hour % 12 || 12;
  return `${hour}:${minute} ${suffix}`;
}
const {
  createNotification,
  getBatchTeacherUserId,
} = require('../../services/notification.service');

// Format a DATE column from node-postgres as a stable YYYY-MM-DD string.
// node-postgres returns DATE columns as JS Date objects anchored to UTC
// midnight; serializing them as JSON produces an ISO timestamp in UTC.
// Clients in any other timezone would then substring(0, 10) and get the
// wrong calendar day. We use the date's UTC components (the calendar day
// the DB actually stored) so the wire format is timezone-independent.
function formatDateColumn(value) {
  if (value == null) return null;
  if (value instanceof Date) {
    return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(value.getUTCDate()).padStart(2, '0')}`;
  }
  return String(value).slice(0, 10);
}

function formatAppealDates(appeal) {
  if (!appeal) return appeal;
  return { ...appeal, appeal_date: formatDateColumn(appeal.appeal_date) };
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
});

function uploadToCloudinary(buffer, originalName) {
  return new Promise((resolve, reject) => {
    const resourceType = originalName.match(/\.(pdf)$/i) ? 'raw' : 'image';
    const stream = cloudinary.uploader.upload_stream(
      { resource_type: resourceType, folder: 'attendance_appeals' },
      (err, result) => (err ? reject(err) : resolve(result))
    );
    streamifier.createReadStream(buffer).pipe(stream);
  });
}

async function ensureAppealDateColumn(client = pool) {
  await client.query(`ALTER TABLE attendance_appeals ADD COLUMN IF NOT EXISTS appeal_date DATE DEFAULT CURRENT_DATE`);
}

// POST /api/attendance/appeal  (multipart: attendance_type, excuse, file?)
const submitAppeal = async (req, res) => {
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await ensureAppealDateColumn(client);
    const userId = req.user.id;
    const { attendance_type, excuse, appeal_date } = req.body;

    if (!['time_in', 'time_out'].includes(attendance_type)) {
      return res.status(400).json({ message: 'attendance_type must be time_in or time_out.' });
    }
    if (typeof excuse !== 'string' || !excuse.trim()) {
      return res.status(400).json({ message: 'An excuse message is required.' });
    }

    const studentRes = await client.query('SELECT id FROM students WHERE user_id = $1', [userId]);
    const student = studentRes.rows[0];
    if (!student) return res.status(404).json({ message: 'Student profile not found.' });

    const today = nowInManilaDateOnly();
    const appealDate = appeal_date === undefined ? today : appeal_date;
    if (!isValidManilaDate(appealDate) || appealDate > today) {
      return res.status(400).json({ message: 'Choose a valid scheduled workday on or before today.' });
    }
    const requestedBatchId = req.body.teacher_batch_id === undefined ? null : Number(req.body.teacher_batch_id);
    if (requestedBatchId !== null && (!Number.isInteger(requestedBatchId) || requestedBatchId <= 0 || requestedBatchId > 2147483647)) {
      return res.status(400).json({ message: 'Choose a valid batch for this appeal.' });
    }
    const schedules = await getStudentSchedules(student.id, { includeHistoricalDays: true, today, db: client });
    const scheduledBatchIds = schedules
      .filter((schedule) => (!schedule.historical || schedule.transferred) &&
        (requestedBatchId === null || requestedBatchId === schedule.teacher_batch_id) &&
        schedule.attendance_dates.split(',').includes(appealDate))
      .map((schedule) => schedule.teacher_batch_id);

    const { rows: [batch] } = await client.query(
      `SELECT tb.id AS teacher_batch_id, tb.teacher_id, tb.supervisor_id
       FROM teacher_batch_students tbs
       JOIN teacher_batches tb ON tb.id = tbs.teacher_batch_id AND tb.archived_at IS NULL
       JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
       LEFT JOIN student_attendance sa ON sa.student_id = tbs.student_id
         AND sa.teacher_batch_id = tb.id AND sa.date = $3
       WHERE tbs.student_id = $1 AND tb.id = ANY($2::int[])
         AND (tbs.deployment_started_on IS NULL OR tbs.deployment_started_on <= $3)
         AND (tbs.deployment_ended_on IS NULL OR tbs.deployment_ended_on > $3)
       ORDER BY (sa.id IS NOT NULL) DESC, tbs.assigned_at DESC, tbs.id DESC
       LIMIT 1`,
      [student.id, scheduledBatchIds, appealDate]
    );
    if (!batch) {
      return res.status(400).json({ message: 'That day is not part of the selected immersion schedule.' });
    }
    const { teacher_batch_id, teacher_id, supervisor_id } = batch;

    // An appeal disputes a window that has already closed, so for TODAY the
    // relevant window must have passed. Without this a student could appeal a
    // Time Out hours before its window opened, or while it was still running,
    // simply by calling the endpoint directly. Past days are always allowed.
    if (appealDate === today) {
      const state = await resolveAttendanceState(teacher_batch_id);
      const sched = state?.schedule || null;
      const label = attendance_type === 'time_in' ? 'Time In' : 'Time Out';
      const close = attendance_type === 'time_in' ? sched?.time_in?.close : sched?.time_out?.close;

      if (!close) {
        return res.status(400).json({
          message: `There is no ${label} window set for your batch yet, so this cannot be appealed.`,
        });
      }

      const [ch, cm] = String(close).split(':').map(Number);
      const tz = state?.timezone || 'Asia/Manila';
      const { hour, minute } = nowInTz(tz);

      if (hour * 60 + minute < ch * 60 + cm) {
        return res.status(400).json({
          message: `The ${label} window is still open. You can appeal ${label.toLowerCase()} once it closes at ${formatWindowTime(close)}.`,
        });
      }
    }

    await client.query('BEGIN');
    transactionOpen = true;
    await client.query('SELECT id FROM students WHERE id = $1 FOR UPDATE', [student.id]);
    const duplicate = await client.query(
      `SELECT id FROM attendance_appeals
       WHERE student_id = $1 AND attendance_type = $2 AND appeal_date = $3`,
      [student.id, attendance_type, appealDate]
    );
    if (duplicate.rows.length > 0) {
      return res.status(409).json({
        message: 'You have already submitted this appeal.',
        appealId: duplicate.rows[0].id,
      });
    }

    let fileUrl = null;
    let fileName = null;
    if (req.file) {
      const result = await uploadToCloudinary(req.file.buffer, req.file.originalname);
      fileUrl = result.secure_url;
      fileName = req.file.originalname;
    }

    const insert = await client.query(
      `INSERT INTO attendance_appeals
        (student_id, teacher_batch_id, teacher_id, attendance_type, appeal_date, excuse, file_url, file_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [student.id, teacher_batch_id, teacher_id, attendance_type, appealDate, excuse.trim(), fileUrl, fileName]
    );

    const full = await client.query(
      `SELECT a.*, s.first_name, s.last_name, s.student_number
       FROM attendance_appeals a JOIN students s ON s.id = a.student_id
       WHERE a.id = $1`,
      [insert.rows[0].id]
    );
    await client.query('COMMIT');
    transactionOpen = false;

    getIO().to(`batch:${teacher_batch_id}`).emit('attendance:appeal_submitted', formatAppealDates(full.rows[0]));

    const reviewerId = await getBatchTeacherUserId(teacher_batch_id).catch(() => null) || supervisor_id;
    void createNotification({
      userId: reviewerId,
      title: 'Attendance appeal submitted',
      message: `${full.rows[0].first_name} ${full.rows[0].last_name} submitted an attendance appeal.`,
      type: 'appeal',
      category: 'attendance',
      priority: 'high',
      actionUrl: '/dashboard/teacher/attendance',
      relatedUserId: userId,
      entityType: 'attendance_appeal',
      entityId: insert.rows[0].id,
      eventKey: `attendance-appeal:${insert.rows[0].id}:teacher`,
    }).catch((err) => console.error('Attendance appeal notification failed:', err.message));

    res.status(201).json({ message: 'Appeal submitted.', appeal: formatAppealDates(full.rows[0]) });
  } catch (err) {
    console.error('submitAppeal error:', err);
    res.status(500).json({ message: 'Failed to submit appeal.' });
  } finally {
    if (transactionOpen) await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
};

// GET /api/attendance/appeals/me
const getMyAppeals = async (req, res) => {
  try {
    await ensureAppealDateColumn();
    const userId = req.user.id;
    const studentRes = await pool.query('SELECT id FROM students WHERE user_id = $1', [userId]);
    const student = studentRes.rows[0];
    if (!student) return res.status(404).json({ message: 'Student profile not found.' });

    const result = await pool.query(
      `SELECT * FROM attendance_appeals WHERE student_id = $1 ORDER BY created_at DESC`,
      [student.id]
    );
    const appeals = result.rows.map(formatAppealDates);
    res.json({ appeals });
  } catch (err) {
    console.error('getMyAppeals error:', err);
    res.status(500).json({ message: 'Failed to fetch appeals.' });
  }
};

// DELETE /api/attendance/appeals/:appealId
// Students may delete any of their own appeals, including reviewed ones, so a
// finished appeal does not linger in their history. The ownership check below
// is what prevents touching anyone else's appeal.
const deleteMyAppeal = async (req, res) => {
  const { appealId } = req.params;
  try {
    await ensureAppealDateColumn();
    const userId = req.user.id;
    const studentRes = await pool.query('SELECT id FROM students WHERE user_id = $1', [userId]);
    const student = studentRes.rows[0];
    if (!student) return res.status(404).json({ message: 'Student profile not found.' });

    const existing = await pool.query(
      `SELECT id, status FROM attendance_appeals WHERE id = $1 AND student_id = $2`,
      [appealId, student.id]
    );
    if (existing.rows.length === 0) {
      return res.status(404).json({ message: 'Appeal not found.' });
    }

    await pool.query(`DELETE FROM attendance_appeals WHERE id = $1`, [appealId]);
    res.json({ message: 'Appeal deleted.', appealId: Number(appealId) });
  } catch (err) {
    console.error('deleteMyAppeal error:', err);
    res.status(500).json({ message: 'Failed to delete appeal.' });
  }
};

module.exports = { upload, submitAppeal, getMyAppeals, deleteMyAppeal };
