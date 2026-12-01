// Run against a disposable local wim_requirements_test database with the application migrations applied.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { Writable } = require('node:stream');
const { test } = require('node:test');

test('two requirement photos, protected Student ID, and automatic teacher approval', {
  skip: !process.env.REQUIREMENTS_TEST_DATABASE_URL,
}, async () => {
  const database = new URL(process.env.REQUIREMENTS_TEST_DATABASE_URL);
  assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname));
  assert.equal(database.pathname, '/wim_requirements_test');
  process.env.DATABASE_URL = database.href;
  process.env.DB_SSL = 'false';
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = randomUUID();

  const pool = require('../db');
  const cloudinary = require('../db/cloudinary');
  const mailer = require('../utils/mailer');
  const { ensureLoginSchema } = require('../services/deviceSessions.service');
  const { ensureIntakeSchema } = require('../services/teacherStudentIntake.service');
  const { ensureDocumentTypesSchema } = require('../controllers/coordinatorControllers/regexes/documentTypeSchema');
  const { generateAccessToken } = require('../utils/generateToken');
  const app = require('../app');
  const photos = new Set();
  const mail = [];
  let uploadAttempts = 0;
  let failAttempt;
  cloudinary.uploader.upload_stream = (_options, done) => {
    const attempt = ++uploadAttempts;
    return new Writable({
      write(_chunk, _encoding, next) { next(); },
      final(next) {
        if (attempt === failAttempt) done(new Error('Fixture upload failed'));
        else {
          const publicId = `fixture-${attempt}`;
          photos.add(publicId);
          done(null, { public_id: publicId, secure_url: `https://example.test/${publicId}` });
        }
        next();
      },
    });
  };
  cloudinary.uploader.destroy = async (id) => { photos.delete(id); };
  mailer.sendMail = async ({ subject }) => { mail.push(subject); return { sent: true }; };

  const tag = randomUUID();
  const { rows: initialCatalog } = await (async () => {
    await ensureLoginSchema();
    await ensureIntakeSchema();
    await ensureDocumentTypesSchema();
    return pool.query('SELECT id FROM document_types WHERE is_active');
  })();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const health = await fetch(`${base}/health`);
  const cookie = health.headers.getSetCookie().find((value) => value.startsWith('csrfToken=')).split(';')[0];
  const csrf = cookie.split('=')[1];
  await health.text();

  async function account(role) {
    const { rows: [user] } = await pool.query(`INSERT INTO users (email, password, role, status, terms_accepted)
      VALUES ($1, 'fixture-password', $2, 'approved', true) RETURNING id, role, email`, [`${role}-${tag}@example.test`, role]);
    const deviceId = randomUUID();
    const sid = randomUUID();
    await pool.query("INSERT INTO account_devices (id, user_id, registration_hash, info) VALUES ($1, $2, $3, '{}')", [deviceId, user.id, deviceId]);
    await pool.query(`INSERT INTO account_sessions (id, user_id, device_id, expires_at, authentication_method)
      VALUES ($1, $2, $3, now() + interval '1 hour', 'otp')`, [sid, user.id, deviceId]);
    return { ...user, token: generateAccessToken({ ...user, sid }) };
  }

  async function request(actor, path, { method = 'GET', body, status = 200 } = {}) {
    const headers = { Authorization: `Bearer ${actor.token}`, Cookie: cookie, 'X-CSRF-Token': csrf };
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const response = await fetch(`${base}${path}`, { method, headers, body });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }

  function upload(student, code, filenames, expected = 201) {
    const data = new FormData();
    data.set('document_code', code);
    for (const name of filenames) {
      const bytes = name.endsWith('.png') ? [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] : [0xff, 0xd8, 0xff, 0];
      data.append('file', new Blob([Uint8Array.from(bytes)], { type: name.endsWith('.png') ? 'image/png' : 'image/jpeg' }), name);
    }
    return request(student, '/student/documents/me/upload', { method: 'POST', body: data, status: expected });
  }

  try {
    await pool.query('UPDATE document_types SET is_active = false WHERE is_active');
    const { rows: [consent, clearance] } = await pool.query(`INSERT INTO document_types (code, name, section)
      VALUES ($1, 'Consent', 'guardian'), ($2, 'Clearance', 'academic') RETURNING id, code`, [`consent-${tag}`, `clearance-${tag}`]);
    const teacher = await account('teacher');
    const student = await account('student');
    await pool.query("INSERT INTO teachers (user_id, first_name, last_name) VALUES ($1, 'Test', 'Teacher')", [teacher.id]);
    const { rows: [profile] } = await pool.query(`INSERT INTO students (user_id, student_number, first_name, last_name, intake_teacher_id)
      VALUES ($1, $2, 'Test', 'Student', $3) RETURNING id, student_number`, [student.id, `ID-${tag}`, teacher.id]);
    const saved = await request(student, '/student/requirements/me', { method: 'PUT', body: { student_number: 'CHANGED', age: 17 } });
    assert.equal(saved.student.student_number, profile.student_number);
    assert.equal(String(saved.student.age), '17');

    assert.match((await upload(student, consent.code, ['1.png', '2.jpg', '3.png'], 400)).error, /two photos/);
    assert.match((await upload(student, consent.code, ['1.png', 'invalid.pdf'], 400)).error, /PNG and JPG/);
    const oversized = new FormData();
    oversized.set('document_code', consent.code);
    oversized.append('file', new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: 'image/jpeg' }), 'large.jpg');
    const sizeError = await request(student, '/student/documents/me/upload', { method: 'POST', body: oversized, status: 413 });
    assert.match(sizeError.error, /10 MB/);
    assert.equal(uploadAttempts, 0);
    const uploaded = await upload(student, consent.code, ['front.png', 'back.jpg']);
    const submissionId = uploaded.submission.id;
    assert.deepEqual(uploaded.documents.map((file) => file.original_name), ['front.png', 'back.jpg']);

    failAttempt = uploadAttempts + 2;
    await upload(student, consent.code, ['replacement.png', 'replacement.jpg'], 500);
    assert.equal(photos.size, 2);
    const afterFailure = await request(student, '/student/requirements/me');
    assert.deepEqual(afterFailure.documents.map((file) => file.original_name), ['front.png', 'back.jpg']);
    assert.equal(afterFailure.requirementStatuses.find((item) => item.code === consent.code).can_upload, true);
    const replaced = await upload(student, consent.code, ['new-consent.png']);
    assert.equal(replaced.submission.submitted_at, null);
    assert.deepEqual(replaced.documents.map((file) => file.original_name), ['new-consent.png']);
    await upload(student, clearance.code, ['clearance.jpg']);
    await pool.query('UPDATE student_requirement_submissions SET submitted_at = now() WHERE id = $1', [submissionId]);
    const rejectedReplacement = await upload(student, consent.code, ['too-late.png'], 409);
    assert.match(rejectedReplacement.error, /Needs Revision/);

    const decide = (type) => request(teacher, `/coordinator/submissions/${submissionId}/requirements/${type.id}/review`, {
      method: 'PUT', body: { status: 'APPROVED' },
    });
    const first = await decide(consent);
    assert.equal(first.submission.status, 'Pending');
    assert.equal(first.automaticallyApproved, false);
    assert.deepEqual(first.documents.filter((file) => file.code === consent.code).map((file) => file.status), ['APPROVED']);
    const last = await decide(clearance);
    assert.equal(last.submission.status, 'Approved');
    assert.equal(last.automaticallyApproved, true);
    assert.equal(last.submission.reviewed_by, teacher.id);
    assert.equal(last.logs.filter(({ action }) => action === 'Approved').length, 1);
    assert.equal((await request(student, '/student/requirements/me')).submission.status, 'Approved');
    assert.match(mail.at(-1), /Requirements Are Approved/);
  } finally {
    try {
      await pool.query(`DELETE FROM submission_logs WHERE submission_id IN (
        SELECT submission.id FROM student_requirement_submissions submission JOIN users account ON account.id = submission.user_id
        WHERE account.email = $1)`, [`student-${tag}@example.test`]);
      await pool.query("DELETE FROM users WHERE email = $1", [`student-${tag}@example.test`]);
      await pool.query("DELETE FROM users WHERE email = $1", [`teacher-${tag}@example.test`]);
      await pool.query('DELETE FROM document_types WHERE code = ANY($1)', [[`consent-${tag}`, `clearance-${tag}`]]);
      await pool.query('UPDATE document_types SET is_active = true WHERE id = ANY($1)', [initialCatalog.map(({ id }) => id)]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await pool.end();
    }
  }
});
