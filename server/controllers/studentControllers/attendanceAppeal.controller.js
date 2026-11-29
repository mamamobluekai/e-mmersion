// Student-facing attendance appeals.
const multer = require('multer');
const path = require('path');
const streamifier = require('streamifier');
const cloudinary = require('../../db/cloudinary');
const pool = require('../../db');
const { getIO } = require('../../sockets');
const { nowInManilaDateOnly, isValidManilaDate } = require('../../utils/manilaDate');
const { buildImmersionDateList, loadExcludedDates } = require('../../utils/immersionDays');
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

const TZ = 'Asia/Manila';

function nowLocalDate(timezone = TZ) {
  // Backwards-compat shim — delegates to the shared Manila helper.
  if (timezone === TZ) return nowInManilaDateOnly();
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
  try {
    await ensureAppealDateColumn(client);
    const userId = req.user.id;
    const { attendance_type, excuse, appeal_date } = req.body;

    if (!['time_in', 'time_out'].includes(attendance_type)) {
      return res.status(400).json({ message: 'attendance_type must be time_in or time_out.' });
    }
    if (!excuse || !excuse.trim()) {
      return res.status(400).json({ message: 'An excuse message is required.' });
    }

    const studentRes = await client.query('SELECT id FROM students WHERE user_id = $1', [userId]);
    const student = studentRes.rows[0];
    if (!student) return res.status(404).json({ message: 'Student profile not found.' });

    // Pick the batch this appeal belongs to.
    //
    // A student can be linked to several teacher batches, and only some of
    // them have a work immersion schedule. `ORDER BY assigned_at DESC LIMIT 1`
    // used to pick whichever row was inserted most recently, which could be a
    // batch with no schedule at all. The appeal was then filed against that
    // batch, its schedule lookup returned zero rows, and the date silently
    // fell back to "today" — so an appeal for Sep 28 was stored as Sep 29 and
    // the student's Day 1 card never showed it as filed.
    //
    // Mirror getActiveBatch() in attendance.controller: prefer the batch whose
    // schedule actually covers the date being appealed, then fall back to the
    // most recent assignment.
    const sentDateForBatch = String(appeal_date || '').trim();
    const preferredDate = isValidManilaDate(sentDateForBatch)
      ? sentDateForBatch
      : nowLocalDate();

    const batchRes = await client.query(
      `SELECT tbs.teacher_batch_id,
              tb.teacher_id, tb.supervisor_id,
              EXISTS (
                SELECT 1 FROM work_immersion_schedules wis
                WHERE wis.teacher_batch_id = tbs.teacher_batch_id
              ) AS has_schedule,
              (EXISTS (
                SELECT 1 FROM work_immersion_schedules wis
                WHERE wis.teacher_batch_id = tbs.teacher_batch_id
                  AND (
                    $2::date BETWEEN wis.start_date AND wis.end_date
                    OR (wis.end_date IS NULL AND wis.start_date <= $2::date)
                  )
              ) OR $2::date = ANY(scheduled_makeup_dates(tb.id, s.id))) AS covers_date
       FROM teacher_batch_students tbs
       JOIN students s ON s.id = tbs.student_id
       JOIN teacher_batches tb ON tb.id = tbs.teacher_batch_id
       JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
       WHERE s.user_id = $1
         AND (to_jsonb(tbs)->>'deployment_started_on' IS NULL OR
           $2::date >= (to_jsonb(tbs)->>'deployment_started_on')::date)
         AND (to_jsonb(tbs)->>'deployment_ended_on' IS NULL OR
           $2::date < (to_jsonb(tbs)->>'deployment_ended_on')::date)
         AND tb.archived_at IS NULL
       ORDER BY covers_date DESC, has_schedule DESC, tbs.assigned_at DESC
       LIMIT 1`,
      [userId, preferredDate]
    );
    if (batchRes.rows.length === 0) {
      return res.status(400).json({ message: 'You are not assigned to a batch yet.' });
    }
    const { teacher_batch_id, teacher_id, supervisor_id } = batchRes.rows[0];

    // The appeal date is the date the student is appealing FOR, not today.
    // The client always sends the day that was clicked in the calendar; we
    // validate it against the student's actual batch attendance dates
    // (mirroring the same weekday-skipping logic that generates the
    // student's My Schedule list) and fall back to Manila today only if
    // the client didn't send one. This makes the audit trail accurate:
    // "appealed Aug 28" really is Aug 28, and the teacher can see exactly
    // which day the student is appealing for.
    //
    // We deliberately do NOT trust work_immersion_schedules.end_date here:
    // older rows may have end_date = NULL (the column was added in a
    // later migration), and using a stored end_date would also mis-validate
    // whenever the stored range is wider than the actual attendance dates
    // (e.g. a schedule that includes a holiday that the teacher removed).
    let appealDate = null;
    const sentDate = String(appeal_date || '').trim();
    if (isValidManilaDate(sentDate)) {
      const batchSchedules = await client.query(
        `SELECT start_date, duration_type, duration_value
         FROM work_immersion_schedules
         WHERE teacher_batch_id = $1`,
        [teacher_batch_id]
      );
      // Build the same immersion date list every other view uses, so a date
      // that is a holiday or supervisor-blocked cannot be appealed as an
      // immersion day. The shared helper works in 'YYYY-MM-DD' strings, which
      // removes the UTC/local mismatch the old inline loop risked.
      const { blocked } = await loadExcludedDates(teacher_batch_id, null);
      const { rows: [makeup] } = await client.query(
        'SELECT $3::date = ANY(scheduled_makeup_dates($1, $2)) AS allowed', [teacher_batch_id, student.id, sentDate]);
      const isInAnySchedule = makeup.allowed || batchSchedules.rows.some((r) =>
        buildImmersionDateList(r.start_date, r.duration_type, r.duration_value, {
          blockedDates: blocked,
        }).includes(sentDate)
      );

      // The batch has no schedule rows at all, so there is no way to validate
      // which day this appeal is for. Filing it against "today" is what caused
      // appeals to be stored on the wrong date and then never appear as filed
      // on the student's day card. Refuse instead of guessing.
      if (batchSchedules.rows.length === 0) {
        return res.status(400).json({
          message: 'Your batch has no immersion schedule yet, so this day cannot be appealed.',
        });
      }

      // The schedule has rows but none of them covers the requested day.
      // Previously this fell through to "today", which silently filed the
      // appeal against the wrong date: the student's day card then never
      // showed an "already appealed" state (the dates did not match), so the
      // same appeal appeared to vanish and the button came back. Rejecting is
      // honest — the client should only ever send a date from its own
      // schedule list.
      if (!isInAnySchedule) {
        return res.status(400).json({
          message: 'That day is not part of your immersion schedule, so it cannot be appealed.',
        });
      }

      appealDate = sentDate;
    }

    // No usable date from the client (missing or malformed). Only now fall
    // back to Manila today, which covers appeals filed from the "today" cards.
    if (!appealDate) appealDate = nowLocalDate();

    // An appeal disputes a window that has already closed, so for TODAY the
    // relevant window must have passed. Without this a student could appeal a
    // Time Out hours before its window opened, or while it was still running,
    // simply by calling the endpoint directly. Past days are always allowed.
    if (appealDate === nowLocalDate()) {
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

    // Guard against duplicate appeals for the same day and type. The student
    // dashboard suppresses the button once an appeal exists, but two tabs or
    // a double tap could still race past that, so enforce it here too.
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

    getIO().to(`batch:${teacher_batch_id}`).emit('attendance:appeal_submitted', formatAppealDates(full.rows[0]));

    const reviewerId = await getBatchTeacherUserId(teacher_batch_id) || supervisor_id;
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
