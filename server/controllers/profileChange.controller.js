const pool = require('../db');
const { normalizeEmail } = require('../utils/normalizeEmail');
const { positiveId, requireThat } = require('../services/partnerDeploymentPolicy');
const { ensureLoginSchema, endSessions, disconnectSessions } = require('../services/deviceSessions.service');
const { createNotification } = require('../services/notification.service');

const roles = { student: 'students', teacher: 'teachers', coordinator: 'coordinators', supervisor: 'supervisors' };
const fields = ['name', 'email', 'phone'];
const reasonText = (value) => typeof value === 'string' ? value.trim() : '';

async function dailyRequestStatus(db, userId) {
  const { rows: [result] } = await db.query(`WITH clock AS (SELECT clock_timestamp() AS checked_at), bounds AS (
    SELECT checked_at, date_trunc('day', checked_at AT TIME ZONE 'Asia/Manila') AS local_day FROM clock
  )
  SELECT checked_at, EXISTS (SELECT 1 FROM profile_change_requests
    WHERE user_id = $1 AND created_at >= (local_day AT TIME ZONE 'Asia/Manila')
      AND created_at < ((local_day + interval '1 day') AT TIME ZONE 'Asia/Manila')) AS submitted_today
  FROM bounds`, [userId]);
  return result;
}

function proposedValue(field, value) {
  if (field === 'name') {
    const first_name = reasonText(value?.first_name);
    const last_name = reasonText(value?.last_name);
    requireThat(first_name && last_name && first_name.length <= 100 && last_name.length <= 100, 'Enter a first and last name up to 100 characters each.');
    return { first_name, last_name };
  }
  const input = reasonText(value);
  if (field === 'email') {
    const email = normalizeEmail(input);
    requireThat(email.length <= 255 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Enter a valid email address.');
    return email;
  }
  requireThat(input.length <= 50 && /^\+?[\d ()-]+$/.test(input) && /^\d{7,15}$/.test(input.replace(/\D/g, '')), 'Enter a phone number with 7 to 15 digits.');
  return input;
}

async function profile(db, userId, lock = false) {
  const { rows: [user] } = await db.query(
    `SELECT id, role, email, phone, status, temporary_password_expires_at FROM users WHERE id = $1 ${lock ? 'FOR NO KEY UPDATE' : ''}`, [userId]);
  const table = roles[user?.role];
  requireThat(table, 'Profile not found.', 404);
  const contact = user.role === 'student' ? ', contact_number, archived_at' : '';
  const { rows: [person] } = await db.query(
    `SELECT first_name, last_name ${contact} FROM ${table} WHERE user_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [userId]);
  requireThat(person && !person.archived_at, 'Profile not found.', 404);
  return { user, table, values: {
    name: { first_name: person.first_name, last_name: person.last_name },
    email: user.email,
    phone: person.contact_number?.trim() || user.phone || '',
  } };
}

function sameValue(field, first, second) {
  return field === 'name' ? first.first_name === second.first_name && first.last_name === second.last_name : first === second;
}

async function checkEmail(db, email, userId) {
  const { rowCount } = await db.query('SELECT 1 FROM users WHERE lower(email) = $1 AND id <> $2 LIMIT 1', [email, userId]);
  requireThat(!rowCount, 'That email address is already in use.', 409);
}

async function transaction(work) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { db.release(); }
}

const respond = (work) => async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try { await work(req, res); }
  catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    if (error.code === '23505') return res.status(409).json({ error: 'That email is already in use or a request for this field is already pending.' });
    console.error('Profile change request:', error.message);
    res.status(500).json({ error: 'Could not process the profile change request.' });
  }
};

const mine = respond(async (req, res) => {
  const { values } = await profile(pool, req.user.id);
  const { submitted_today: submittedToday } = await dailyRequestStatus(pool, req.user.id);
  const { rows } = await pool.query(`SELECT id, field, current_value, requested_value, reason, status, review_note, created_at, reviewed_at
    FROM profile_change_requests WHERE user_id = $1
    ORDER BY (status = 'pending') DESC, created_at DESC, id DESC LIMIT 30`, [req.user.id]);
  res.json({ current: values, requests: rows, submittedToday });
});

const submit = respond(async (req, res) => {
  const { field, value, reason: rawReason } = req.body || {};
  const reason = reasonText(rawReason);
  requireThat(fields.includes(field), 'Choose which profile information to change.');
  requireThat(reason.length > 0 && reason.length <= 1000, 'Enter a reason up to 1,000 characters.');
  const requested = proposedValue(field, value);
  const request = await transaction(async (db) => {
    const { user, values } = await profile(db, req.user.id, true);
    requireThat(['approved', 'active'].includes(user.status) && !user.temporary_password_expires_at, 'Finish activating your account before requesting a change.', 409);
    const { checked_at: submittedAt, submitted_today: submittedToday } = await dailyRequestStatus(db, user.id);
    requireThat(!submittedToday, 'You already sent a profile change request today. You can send another after midnight Philippine time.', 409);
    requireThat(!sameValue(field, values[field], requested), 'Enter information different from your current profile.');
    if (field === 'email') await checkEmail(db, requested, user.id);
    const { rows: [record] } = await db.query(`INSERT INTO profile_change_requests
      (user_id, field, current_value, requested_value, reason, created_at) VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, field, current_value, requested_value, reason, status, created_at`,
    [user.id, field, JSON.stringify(values[field]), JSON.stringify(requested), reason, submittedAt]);
    return record;
  });
  res.status(201).json({ request });
});

const adminList = respond(async (req, res) => {
  const status = req.query.status ?? 'pending';
  requireThat(['pending', 'approved', 'denied'].includes(status), 'Choose a valid request status.');
  const before = req.query.before == null ? null : positiveId(req.query.before);
  const { rows } = await pool.query(`SELECT r.*, u.role, u.email AS account_email
    FROM profile_change_requests r JOIN users u ON u.id = r.user_id
    WHERE r.status = $1 AND ($2::int IS NULL OR r.id < $2) ORDER BY r.id DESC LIMIT 51`, [status, before]);
  const requests = rows.slice(0, 50);
  res.json({ requests, next: rows.length > 50 ? requests.at(-1).id : null });
});

const review = respond(async (req, res) => {
  const id = positiveId(req.params.id);
  const { decision, emailConfirmed } = req.body || {};
  const note = reasonText(req.body?.note);
  requireThat(['approved', 'denied'].includes(decision), 'Choose Approve or Deny.');
  requireThat(note.length <= 1000 && (decision !== 'denied' || note), 'Enter a reason when denying the request, up to 1,000 characters.');
  await ensureLoginSchema();
  const result = await transaction(async (db) => {
    const { rows: [request] } = await db.query('SELECT * FROM profile_change_requests WHERE id = $1 FOR UPDATE', [id]);
    requireThat(request, 'Request not found.', 404);
    requireThat(request.status === 'pending', 'This request was already reviewed.', 409);
    const { user_id: userId, field, requested_value: requested } = request;
    let ended = [];
    if (decision === 'approved') {
      const { user, table, values } = await profile(db, userId, true);
      requireThat(['approved', 'active'].includes(user.status) && !user.temporary_password_expires_at, 'This account is no longer active.', 409);
      requireThat(sameValue(field, values[field], request.current_value), 'The profile changed after this request was filed. Deny this request and ask the user to submit a new one.', 409);
      if (field === 'name') {
        await db.query(`UPDATE ${table} SET first_name = $2, last_name = $3, updated_at = now() WHERE user_id = $1`, [userId, requested.first_name, requested.last_name]);
      } else if (field === 'phone') {
        await db.query('UPDATE users SET phone = $2, updated_at = now() WHERE id = $1', [userId, requested]);
        if (user.role === 'student') await db.query('UPDATE students SET contact_number = $2, updated_at = now() WHERE user_id = $1', [userId, requested]);
      } else {
        requireThat(emailConfirmed === true, 'Confirm that you verified the requester controls the new email.');
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`profile-change-email:${requested}`]);
        await checkEmail(db, requested, userId);
        await db.query('UPDATE users SET email = $2, updated_at = now(), login_security_version = login_security_version + 1 WHERE id = $1', [userId, requested]);
        if (user.role === 'student') await db.query('UPDATE students SET email = $2, updated_at = now() WHERE user_id = $1', [userId, requested]);
        await db.query('DELETE FROM password_reset_tokens WHERE user_id = $1', [userId]);
        await db.query('DELETE FROM login_otp_verifications WHERE user_id = $1', [userId]);
        ended = await endSessions(db, userId);
      }
    }
    await db.query('UPDATE profile_change_requests SET status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now() WHERE id = $1',
      [id, decision, note || null, req.user.id]);
    return { userId, field, ended };
  });
  disconnectSessions(result.ended);
  void createNotification({ userId: result.userId, title: `Profile change ${decision}`,
    message: `Your ${result.field} change request was ${decision}. View your profile for details.`,
    actionUrl: '', entityType: 'profile_change_request', entityId: id, eventKey: `profile-change:${id}:reviewed` })
    .catch((error) => console.error('Profile change notification:', error.message));
  res.json({ status: decision });
});

module.exports = { mine, submit, adminList, review };
