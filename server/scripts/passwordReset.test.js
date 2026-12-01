const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');

test('password recovery works for every sign-in role', async () => {
  const database = new URL(process.env.LOGIN_OTP_TEST_DATABASE_URL || 'postgresql://127.0.0.1/wim_login_otp_test');
  assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname));
  assert.equal(database.pathname, '/wim_login_otp_test');
  process.env.DATABASE_URL = database.href;
  process.env.DB_SSL = 'false';
  process.env.NODE_ENV = 'test';
  process.env.CLIENT_URL = 'https://immersion.example.com/';
  process.env.JWT_SECRET = randomBytes(32).toString('hex');

  const pool = require('../db');
  const mailer = require('../utils/mailer');
  mailer.verifyStartup = () => {};
  mailer.mailConfigError = () => null;
  const emails = new Map();
  const approvals = new Map();
  let failDelivery = false;
  mailer.sendMail = async ({ to, subject, text }) => {
    if (failDelivery) throw new Error('Simulated mail delivery error');
    if (subject === 'Password Reset Instructions') emails.set(to, text);
    if (subject.endsWith('Account is Approved')) approvals.set(to, text);
    return { sent: true };
  };
  const { hashPassword } = require('../utils/hashPassword');
  const { NO_PASSWORD_SENTINEL } = require('../utils/passwordPolicy');
  const { issueAndEmailApprovalLink } = require('../services/approvalLink.service');
  const { ensureLoginSchema } = require('../services/deviceSessions.service');
  const { initializeSocket, getIO } = require('../sockets');
  const app = require('../app');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  initializeSocket(server);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const ids = [];
  const suffix = randomBytes(6).toString('hex');
  const oldPassword = 'Original42';
  const newPassword = 'RiverStone42!';
  const newCredentials = { password: newPassword, confirmPassword: newPassword };
  const shortCredentials = { password: 'RiverStone4', confirmPassword: 'RiverStone4' };

  let csrfToken;
  let cookie;

  async function request(path, { body, token } = {}) {
    const headers = { Cookie: cookie, 'X-CSRF-Token': csrfToken };
    if (body) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`${base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body && JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }

  async function account(role, email, status = 'approved') {
    const { rows: [user] } = await pool.query(
      `INSERT INTO users (email, password, role, status, terms_accepted)
       VALUES ($1, $2, $3, $4, true) RETURNING id, email, role`,
      [email, await hashPassword(oldPassword), role, status],
    );
    ids.push(user.id);
    return user;
  }

  const forgot = (email) => request('/users/forgot-password', { body: { email } });
  const verify = (token) => request('/users/verify-reset-token', { body: { token } });
  const reset = (token, credentials = newCredentials) => request('/users/reset-password', { body: { token, ...credentials } });
  const login = (role, email, password) => request(role === 'admin' ? '/admin/login' : `/users/login/${role}`, {
    body: { email, password, role },
  });

  function linkFor(email, role) {
    const text = emails.get(email);
    assert.match(text, /valid for 5 days/);
    const link = new URL(text.match(/https:\/\/\S+/)[0]);
    assert.equal(link.origin, 'https://immersion.example.com');
    assert.equal(link.pathname, '/set-password');
    assert.equal(link.searchParams.get('role'), role);
    return link.searchParams.get('token');
  }

  try {
    await ensureLoginSchema();
    const csrfResponse = await fetch(`${base}/users/csrf-token`);
    ({ csrfToken } = await csrfResponse.json());
    cookie = csrfResponse.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
    assert.ok(csrfToken);
    const pending = await account('student', `pending-${suffix}@example.com`, 'pending_activation');
    const inactive = await account('supervisor', `inactive-${suffix}@example.com`, 'disapproved');
    const unknown = await forgot(`unknown-${suffix}@example.com`);
    assert.equal(unknown.status, 200);
    assert.equal((await request('/users/set-password', { body: {} })).status, 410);
    for (const user of [pending, inactive]) {
      assert.deepEqual(await forgot(user.email), unknown);
      assert.equal(emails.has(user.email), false);
    }

    const users = [
      await account('student', `student${suffix}@gmail.com`, 'active'),
      await account('teacher', `teacher${suffix}+school@outlook.com`),
      await account('supervisor', `supervisor${suffix}@example.com`),
      await account('coordinator', `coordinator${suffix}-school@yahoo.com`),
      await account('admin', `Admin${suffix}@example.com`),
    ];
    process.env.LOGIN_OTP_TEST_ACCOUNTS = [...users, pending].map(({ email }) => email).join(',');

    for (const user of users) {
      const enteredEmail = user.role === 'student' ? `Student.${suffix}+school@Gmail.com` : user.email.toLowerCase();
      const original = await login(user.role, enteredEmail, oldPassword);
      assert.equal(original.status, 200, `${user.role}: ${original.data.error}`);
      assert.deepEqual(await forgot(enteredEmail), unknown);
      const token = linkFor(user.email, user.role);
      assert.deepEqual(await verify(token), { status: 200, data: { valid: true, role: user.role } });

      if (user.role === 'student') {
        const short = await reset(token, shortCredentials);
        assert.equal(short.status, 400);
        assert.match(short.data.errors.find(({ field }) => field === 'password')?.message, /at least 12 characters/);
        assert.equal((await reset(token, { ...newCredentials, confirmPassword: 'UnmatchedPassword27' })).status, 400);
        const tooLong = 'Password5' + 'é'.repeat(32);
        assert.equal((await reset(token, { password: tooLong, confirmPassword: tooLong })).status, 400);
        const concurrent = await Promise.all([reset(token), reset(token)]);
        assert.deepEqual(concurrent.map(({ status }) => status).sort(), [200, 401]);
      } else {
        assert.equal((await reset(token)).status, 200);
      }
      assert.equal((await request('/users/me', { token: original.data.accessToken })).status, 401);
      const signedIn = await login(user.role, enteredEmail, newPassword);
      assert.equal(signedIn.status, 200, `${user.role}: ${signedIn.data.error}`);
      assert.equal(signedIn.data.user.role, user.role);
    }

    const [student, teacher, supervisor] = users;
    assert.equal((await login(student.role, student.email, oldPassword)).status, 401);
    assert.equal((await verify(linkFor(student.email, student.role))).status, 401);
    await forgot(student.email);
    const expired = linkFor(student.email, student.role);
    await pool.query("UPDATE password_reset_tokens SET expires_at = LOCALTIMESTAMP - interval '1 second' WHERE token = $1", [expired]);
    assert.equal((await verify(expired)).status, 401);

    await forgot(teacher.email);
    const stale = linkFor(teacher.email, teacher.role);
    await pool.query('UPDATE users SET email = $1 WHERE id = $2', [`newteacher${suffix}@example.com`, teacher.id]);
    assert.equal((await verify(stale)).status, 401);
    assert.equal((await pool.query('SELECT 1 FROM password_reset_tokens WHERE token = $1', [stale])).rowCount, 0);

    await forgot(supervisor.email);
    const suspended = linkFor(supervisor.email, supervisor.role);
    await pool.query("UPDATE users SET status = 'disapproved' WHERE id = $1", [supervisor.id]);
    assert.equal((await verify(suspended)).status, 401);

    await pool.query("UPDATE users SET temporary_password_expires_at = now() + interval '1 hour' WHERE id = $1", [pending.id]);
    const temporary = await login(pending.role, pending.email, oldPassword);
    assert.equal(temporary.status, 200, temporary.data.error);
    assert.equal(temporary.data.user.must_change_password, true);
    const shortActivation = await request('/users/activation/set-password', {
      body: shortCredentials, token: temporary.data.accessToken,
    });
    assert.equal(shortActivation.status, 400);
    assert.match(shortActivation.data.error, /at least 12 characters/);
    const activation = await request('/users/activation/set-password', { body: newCredentials, token: temporary.data.accessToken });
    assert.equal(activation.status, 200, activation.data.error);
    assert.equal(activation.data.user.status, 'active');

    const firstPassword = await account('coordinator', `approval-${suffix}@example.com`);
    await pool.query('UPDATE users SET password = $1 WHERE id = $2', [NO_PASSWORD_SENTINEL, firstPassword.id]);
    const approval = await issueAndEmailApprovalLink({ ...firstPassword, password: NO_PASSWORD_SENTINEL });
    assert.equal(approval.linkSent, true);
    assert.equal(approval.emailSent, true);
    assert.match(approvals.get(firstPassword.email), /https:\/\/immersion\.example\.com\/set-password\?token=/);
    assert.equal((await verify(approval.token)).status, 200);
    assert.equal((await reset(approval.token)).status, 200);

    failDelivery = true;
    assert.deepEqual(await forgot(student.email), unknown);
  } finally {
    await getIO().close();
    await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [ids]);
    await pool.end();
  }
});
