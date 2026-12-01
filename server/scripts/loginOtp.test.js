const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const jwt = require('jsonwebtoken');
const xlsx = require('xlsx');

test('email OTP, trusted devices, and Admin session controls', async () => {
  const database = new URL(process.env.LOGIN_OTP_TEST_DATABASE_URL || 'postgresql://127.0.0.1/wim_login_otp_test');
  assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname));
  assert.equal(database.pathname, '/wim_login_otp_test');
  process.env.DATABASE_URL = database.href;
  process.env.DB_SSL = 'false';
  process.env.NODE_ENV = 'test';
  process.env.CLIENT_URL = 'http://localhost:5173';
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.LOGIN_OTP_SECRET = randomBytes(32).toString('hex');
  delete process.env.LOGIN_OTP_TEST_ACCOUNTS;

  const pool = require('../db');
  const mailer = require('../utils/mailer');
  const { hashPassword } = require('../utils/hashPassword');
  const { getApprovalRecipient } = require('../services/approvalLink.service');
  const { resendTemporaryPassword, sendTemporaryPasswordEmail } = require('../services/studentActivation.service');
  const { nowInManilaDateOnly } = require('../utils/manilaDate');
  const { ensureLoginSchema } = require('../services/deviceSessions.service');
  const { initializeSocket, getIO } = require('../sockets');
  const app = require('../app');
  const mail = new Map();
  const rejectedDelivery = new Set();
  mailer.mailConfigError = () => null;
  mailer.sendMail = async ({ to, subject, text }) => {
    if (rejectedDelivery.has(to)) return { sent: false, reason: 'Fixture delivery rejected.' };
    mail.set(`${to}:${subject}`, text);
    return { sent: true };
  };
  const codeFor = (email) => mail.get(`${email}:Your e-MMERSION sign-in code`)?.match(/\b\d{6}\b/)?.[0];
  const ids = [];
  const server = app.listen(0, '127.0.0.1');
  const suffix = randomBytes(5).toString('hex');
  const password = 'Test!SignIn64';
  const otpPath = '/users/login/otp';
  await once(server, 'listening');
  initializeSocket(server);

  function browser(agent = 'Mozilla/5.0 (Windows NT 10.0) Chrome/144.0') {
    const cookies = new Map();
    let csrf;
    async function request(path, { method = 'GET', body, token, download = false } = {}) {
      const headers = { 'User-Agent': agent, Cookie: [...cookies.values()].join('; ') };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (csrf) headers['X-CSRF-Token'] = csrf;
      if (body) headers['Content-Type'] = 'application/json';
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
        method, headers, body: body && JSON.stringify(body),
      });
      for (const value of response.headers.getSetCookie()) {
        const pair = value.split(';')[0];
        cookies.set(pair.split('=')[0], pair);
      }
      if (download && response.ok) {
        return { status: response.status, headers: response.headers, data: Buffer.from(await response.arrayBuffer()) };
      }
      const data = await response.json();
      csrf = data.csrfToken || csrf;
      return { status: response.status, data, cookies: response.headers.getSetCookie() };
    }
    return {
      request,
      init: () => request('/users/csrf-token'),
      useLegacyTrustCookie() {
        const name = [...cookies.keys()].find((key) => key.startsWith('wimTrust-'));
        assert.ok(name);
        cookies.set('wimTrust', cookies.get(name).replace(name, 'wimTrust'));
        cookies.delete(name);
      },
    };
  }

  async function account(role) {
    const email = `${role}-${ids.length}-${suffix}@example.com`;
    const { rows: [user] } = await pool.query(`INSERT INTO users (email, password, role, status, terms_accepted, new_login_email_alerts)
      VALUES ($1, $2, $3, 'approved', true, true) RETURNING id, email, role`, [email, await hashPassword(password), role]);
    ids.push(user.id);
    return user;
  }

  const login = (client, user, value = password, rememberMe = false) => client.request(user.role === 'admin' ? '/admin/login' : `/users/login/${user.role}`, {
    method: 'POST', body: { email: user.email, password: value, role: user.role, rememberMe },
  });
  const verify = (client, challengeId, code, trustDevice = false) => client.request(`${otpPath}/verify`, {
    method: 'POST', body: { challengeId, code, trustDevice },
  });
  const resend = (client, challengeId) => client.request(`${otpPath}/resend`, { method: 'POST', body: { challengeId } });

  async function challenge(client, user, value, rememberMe) {
    const response = await login(client, user, value, rememberMe);
    assert.equal(response.status, 202, response.data.error);
    assert.equal(response.data.otpRequired, true);
    assert.equal(response.data.accessToken, undefined);
    assert.equal(response.cookies.some((cookie) => cookie.startsWith('refreshToken=')), false);
    assert.match(response.data.maskedEmail, /•••@example\.com$/);
    return response.data.challengeId;
  }

  try {
    await ensureLoginSchema();
    const admin = await account('admin');
    const clients = {};
    for (const user of [admin, ...await Promise.all(['coordinator', 'teacher', 'supervisor', 'student'].map(account))]) {
      const client = browser();
      await client.init();
      const id = await challenge(client, user);
      assert.equal((await client.request('/users/me')).status, 401);
      const response = await verify(client, id, codeFor(user.email), true);
      assert.equal(response.status, 200, response.data.error);
      assert.equal(response.data.user.role, user.role);
      const { iat, exp, sid } = jwt.decode(response.data.accessToken);
      assert.equal(exp - iat, 900);
      const refreshCookie = response.cookies.find((cookie) => cookie.startsWith('refreshToken='));
      const refresh = jwt.decode(refreshCookie.split(';')[0].slice('refreshToken='.length));
      assert.ok(refresh.exp - refresh.iat <= 7 * 86400);
      const { rows: [normalSession] } = await pool.query('SELECT expires_at FROM account_sessions WHERE id = $1', [sid]);
      assert.ok(Math.abs(new Date(normalSession.expires_at).getTime() - Date.now() - 7 * 86400_000) < 5000);
      assert.ok(response.cookies.some((cookie) => /^wimTrust-[\w-]+=[^;]+;.*HttpOnly.*SameSite=Lax/.test(cookie)));
      assert.equal((await client.request('/users/me', { token: response.data.accessToken })).status, 200);
      assert.equal((await verify(client, id, codeFor(user.email))).status, 400);
      clients[user.role] = { user, client, token: response.data.accessToken };
    }

    const { user, client, token } = clients.student;
    const adminToken = clients.admin.token;
    const adminClient = clients.admin.client;
    const adminRequest = (path, method) => adminClient.request(`/admin/login-activity${path}`, { method, token: adminToken });
    const downloadActivity = (query, format) => {
      const params = new URLSearchParams(query);
      params.set('format', format);
      return adminClient.request(`/admin/login-activity?${params}`, { token: adminToken, download: true });
    };
    assert.equal((await client.request('/admin/login-activity', { token })).status, 403);
    assert.equal((await client.request('/admin/login-activity?format=xlsx', { token })).status, 403);
    assert.equal((await adminRequest('?format=pdf')).status, 400);
    const ownDevices = await clients.supervisor.client.request('/users/security/devices', { token: clients.supervisor.token });
    assert.equal(ownDevices.status, 200, ownDevices.data.error);
    const [ownDevice] = ownDevices.data.devices;
    assert.equal(ownDevice.trusted, true);
    assert.equal((await clients.supervisor.client.request(`/users/security/devices/${ownDevice.id}/trust`, {
      method: 'DELETE', token: clients.supervisor.token,
    })).status, 200);
    await challenge(clients.supervisor.client, clients.supervisor.user);
    await pool.query("UPDATE account_devices SET trust_expires_at = now() WHERE user_id = $1", [clients.coordinator.user.id]);
    await challenge(clients.coordinator.client, clients.coordinator.user);
    const suspiciousBrowser = clients.teacher.client;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      assert.equal((await login(suspiciousBrowser, clients.teacher.user, 'Wrong!Password5')).status, 401);
    }
    await challenge(suspiciousBrowser, clients.teacher.user);
    const trusted = await login(client, user);
    assert.equal(trusted.status, 200, trusted.data.error);
    const trustedToken = trusted.data.accessToken;
    assert.equal((await client.request('/users/me', { token })).status, 401);

    const other = browser('Mozilla/5.0 (X11; Linux x86_64) Firefox/145.0');
    await other.init();
    const id = await challenge(other, user, password, true);
    assert.equal((await client.request('/users/me', { token: trustedToken })).status, 200);
    const previousCode = codeFor(user.email);
    const incorrect = previousCode === '000000' ? '000001' : '000000';
    assert.equal((await verify(other, id, incorrect)).status, 400);
    assert.equal((await resend(other, id)).status, 429);
    await pool.query("UPDATE login_otp_verifications SET expires_at = now(), sent_at = now() - interval '61 seconds' WHERE user_id = $1", [user.id]);
    assert.equal((await verify(other, id, previousCode)).status, 400);
    assert.equal((await resend(other, id)).status, 202);
    assert.notEqual(codeFor(user.email), previousCode);
    assert.equal((await verify(other, id, previousCode)).status, 400);
    const newSession = await verify(other, id, codeFor(user.email));
    assert.equal(newSession.status, 200, newSession.data.error);
    const rememberedToken = newSession.data.accessToken;
    const { sid: rememberedId } = jwt.decode(rememberedToken);
    const { rows: [remembered] } = await pool.query('SELECT expires_at FROM account_sessions WHERE id = $1', [rememberedId]);
    assert.ok(Math.abs(new Date(remembered.expires_at).getTime() - Date.now() - 30 * 86400_000) < 5000);
    await pool.query("UPDATE account_sessions SET last_active_at = now() - interval '16 minutes' WHERE id = $1", [rememberedId]);
    const sessionStatus = await other.request('/users/session', { token: rememberedToken });
    assert.equal(sessionStatus.status, 200, sessionStatus.data.error);
    assert.ok(sessionStatus.data.remainingMs <= 14 * 60_000);
    const silentRefresh = await other.request('/users/refresh', { method: 'POST' });
    assert.equal(silentRefresh.status, 200, silentRefresh.data.error);
    const statusAfterRefresh = await other.request('/users/session', { token: silentRefresh.data.accessToken });
    assert.ok(statusAfterRefresh.data.remainingMs <= sessionStatus.data.remainingMs);
    const { rows: [afterRefresh] } = await pool.query('SELECT expires_at FROM account_sessions WHERE id = $1', [rememberedId]);
    assert.deepEqual(afterRefresh.expires_at, remembered.expires_at);
    const userActivity = await other.request('/users/session/activity', { method: 'POST', token: silentRefresh.data.accessToken });
    assert.equal(userActivity.status, 200, userActivity.data.error);
    assert.ok(userActivity.data.remainingMs > 29 * 60_000);
    assert.equal((await client.request('/users/me', { token: trustedToken })).status, 401);
    assert.ok(mail.has(`${user.email}:New Login Detected – Your Account Was Accessed`));

    const loginFailure = await login(other, user, 'Wrong!Password5');
    assert.equal(loginFailure.status, 401);
    const history = await adminRequest(`?search=${encodeURIComponent(user.email)}&role=student`);
    assert.equal(history.status, 200, history.data.error);
    assert.ok(history.data.entries.some((entry) => entry.login_status === 'success' && entry.otp_status === 'verified'));
    assert.ok(history.data.entries.some((entry) => entry.login_status === 'failed' && entry.otp_status === 'failed'));
    assert.ok(history.data.entries.some((entry) => entry.login_status === 'failed' && entry.otp_status === null));
    await pool.query(`INSERT INTO students (user_id, first_name, last_name, track_strand)
      VALUES ($1, 'Monitoring', 'Filter Fixture', 'STEM')`, [user.id]);
    const today = nowInManilaDateOnly();
    const filterQuery = new URLSearchParams({ search: 'monitoring filter', role: 'student',
      loginStatus: 'success', otpStatus: 'verified', from: today, to: today });
    const filtered = await adminRequest(`?${filterQuery}`);
    assert.equal(filtered.status, 200, filtered.data.error);
    assert.ok(filtered.data.entries.length > 0);
    assert.ok(filtered.data.entries.every((entry) => entry.email === user.email && entry.role === 'student'
      && entry.login_status === 'success' && entry.otp_status === 'verified'));
    filterQuery.set('to', '2000-01-01');
    assert.equal((await adminRequest(`?${filterQuery}`)).status, 400);
    filterQuery.set('from', '2000-01-01');
    const differentDate = await adminRequest(`?${filterQuery}`);
    assert.equal(differentDate.status, 200, differentDate.data.error);
    assert.deepEqual(differentDate.data.entries, []);

    filterQuery.set('from', today);
    filterQuery.set('to', today);
    // Add enough matching events to span two table pages.
    await pool.query(`INSERT INTO account_login_events (user_id, event_type, otp_status, info)
      SELECT $1, 'login', 'verified', '{}'::jsonb FROM generate_series(1, 26)`, [user.id]);
    const paged = await adminRequest(`?${filterQuery}`);
    assert.equal(paged.data.entries.length, 25);
    assert.equal(paged.data.hasMore, true);
    filterQuery.set('page', '2');
    const csv = await downloadActivity(filterQuery, 'csv');
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /^text\/csv/);
    assert.match(csv.headers.get('content-disposition'), /login-activity-\d{4}-\d{2}-\d{2}\.csv/);
    assert.equal(csv.headers.get('cache-control'), 'private, no-store');
    const [header, ...rows] = csv.data.toString('utf8').trim().split('\r\n');
    assert.match(header, /"Sign-in Time \(PHT\)"/);
    assert.equal(rows.length, filtered.data.entries.length + 26);
    assert.ok(rows.every((row) => row.includes(`"${user.email}","student"`) && row.includes('"Successful","Verified"')));

    const devicesPath = `?view=devices&role=student&search=${encodeURIComponent(user.email)}`;
    const devices = await adminRequest(devicesPath);
    assert.equal(devices.status, 200, devices.data.error);
    assert.equal(devices.data.entries.length, 1, 'Only the trusted browser should appear');
    const [device] = devices.data.entries;
    assert.equal(device.user_id, user.id);
    assert.equal(device.browser, 'Chrome');
    const devicesFile = await downloadActivity(devicesPath.slice(1), 'xlsx');
    assert.match(devicesFile.headers.get('content-type'), /^application\/vnd.openxmlformats-officedocument.spreadsheetml.sheet/);
    const deviceWorkbook = xlsx.read(devicesFile.data);
    const [savedDevice] = xlsx.utils.sheet_to_json(deviceWorkbook.Sheets['Trusted Devices']);
    assert.equal(savedDevice.Email, user.email);
    assert.equal(savedDevice.Browser, device.browser);
    assert.ok(savedDevice['Trust Last Used (PHT)']);
    assert.ok(savedDevice['Expires (PHT)']);
    const expiredDevices = await adminRequest(`?view=devices&search=${encodeURIComponent(clients.coordinator.user.email)}`);
    assert.equal(expiredDevices.status, 200, expiredDevices.data.error);
    assert.deepEqual(expiredDevices.data.entries, []);
    assert.equal((await adminRequest(`/${user.id}/devices/${device.id}/trust`, 'DELETE')).status, 200);
    const revokedDevices = await adminRequest(devicesPath);
    assert.equal(revokedDevices.status, 200, revokedDevices.data.error);
    assert.deepEqual(revokedDevices.data.entries, []);

    const sessionsPath = `?view=sessions&role=student&search=${encodeURIComponent(user.email)}`;
    const active = await adminRequest(sessionsPath);
    assert.equal(active.status, 200, active.data.error);
    assert.equal(active.data.entries.length, 1);
    assert.equal(active.data.entries[0].browser, 'Firefox');
    const sessionsFile = await downloadActivity(sessionsPath.slice(1), 'csv');
    const [sessionsHeader, sessionsRow] = sessionsFile.data.toString('utf8').trim().split('\r\n');
    assert.match(sessionsHeader, /"Last Active \(PHT\)","Expires \(PHT\)"/);
    assert.ok(sessionsRow.includes('"Firefox"'));
    assert.equal((await adminRequest(`/${user.id}/sessions/${active.data.entries[0].id}`, 'DELETE')).status, 200);
    const ended = await adminRequest(sessionsPath);
    assert.equal(ended.status, 200, ended.data.error);
    assert.deepEqual(ended.data.entries, []);
    assert.equal((await other.request('/users/me', { token: newSession.data.accessToken })).status, 401);
    assert.equal((await other.request('/users/refresh', { method: 'POST' })).status, 401);
    const { rows: actions } = await pool.query("SELECT action FROM audit_logs WHERE user_id = $1 AND module = 'login_activity'", [admin.id]);
    assert.deepEqual(actions.map(({ action }) => action).sort(), ['revoke_trusted_device', 'terminate_session']);

    const nextId = await challenge(client, user);
    const valid = codeFor(user.email);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal((await verify(client, nextId, valid === '000000' ? '000001' : '000000')).status, 400);
    }
    assert.equal((await verify(client, nextId, valid)).status, 400);
    assert.equal((await login(client, user)).status, 429);
    const flaggedQuery = new URLSearchParams({ view: 'suspicious', search: user.email, otpStatus: 'failed' });
    const flagged = await adminRequest(`?${flaggedQuery}`);
    assert.equal(flagged.status, 200, flagged.data.error);
    assert.ok(flagged.data.entries.some((entry) => entry.flags.includes('otp_attempt_limit')));
    assert.ok(flagged.data.entries.some((entry) => entry.flags.includes('unfamiliar_session_replacement')));
    const flaggedFile = await downloadActivity(flaggedQuery, 'xlsx');
    const flaggedWorkbook = xlsx.read(flaggedFile.data);
    const savedFlags = xlsx.utils.sheet_to_json(flaggedWorkbook.Sheets['Flagged Activity']);
    assert.equal(savedFlags.length, flagged.data.entries.length);
    assert.ok(savedFlags.every((row) => row['Security Flags'] && row['OTP Status'] === 'Failed'));
    const ordinary = await adminRequest(`?view=suspicious&search=${encodeURIComponent(admin.email)}`);
    assert.equal(ordinary.status, 200, ordinary.data.error);
    assert.deepEqual(ordinary.data.entries, []);

    const teacher = clients.teacher;
    const resetToken = randomBytes(32).toString('hex');
    const newPassword = 'Test!Reset64';
    await pool.query("INSERT INTO password_reset_tokens (user_id, token, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [teacher.user.id, resetToken]);
    const reset = () => teacher.client.request('/users/reset-password', {
      method: 'POST', body: { token: resetToken, password: newPassword, confirmPassword: newPassword },
    });
    const resets = await Promise.all([reset(), reset()]);
    assert.deepEqual(resets.map(({ status }) => status).sort(), [200, 401]);
    assert.equal((await teacher.client.request('/users/me', { token: teacher.token })).status, 401);
    assert.equal((await teacher.client.request('/users/refresh', { method: 'POST' })).status, 401);
    await challenge(teacher.client, teacher.user, newPassword);

    const demoAdmin = await account('admin');
    const demoStudent = await account('student');
    process.env.LOGIN_OTP_TEST_ACCOUNTS = ` ${demoAdmin.email.toUpperCase()}, ${demoStudent.email} `;
    const demoClient = browser();
    await demoClient.init();
    assert.equal((await login(demoClient, demoAdmin, 'Wrong!Password5')).status, 401);
    const demo = await login(demoClient, demoAdmin);
    assert.equal(demo.status, 200, demo.data.error);
    assert.equal(codeFor(demoAdmin.email), undefined);
    assert.equal((await demoClient.request('/users/me', { token: demo.data.accessToken })).status, 200);
    const deviceState = await demoClient.request('/users/security/devices', { token: demo.data.accessToken });
    assert.equal(deviceState.data.devices[0].trusted, false);
    const demoHistory = await demoClient.request('/admin/login-activity?search=' + demoAdmin.email, { token: demo.data.accessToken });
    assert.ok(demoHistory.data.entries.some((entry) => entry.flags.includes('test_account_sign_in')));
    const refreshed = await demoClient.request('/users/refresh', { method: 'POST' });
    assert.equal(refreshed.status, 200, refreshed.data.error);
    const demoStudentToken = await login(demoClient, demoStudent);
    assert.equal(demoStudentToken.status, 200);
    assert.equal(codeFor(demoStudent.email), undefined);
    const unlisted = await account('student');
    await challenge(demoClient, unlisted);
    const sharedBrowser = browser();
    await sharedBrowser.init();
    const firstShared = await account('student');
    const secondShared = await account('coordinator');
    const firstChallenge = await challenge(sharedBrowser, firstShared);
    const firstVerified = await verify(sharedBrowser, firstChallenge, codeFor(firstShared.email), true);
    assert.equal(firstVerified.status, 200);
    assert.equal((await sharedBrowser.request('/users/logout', { method: 'POST', token: firstVerified.data.accessToken })).status, 200);
    await sharedBrowser.init();
    sharedBrowser.useLegacyTrustCookie();
    const migrated = await login(sharedBrowser, firstShared);
    assert.equal(migrated.status, 200);
    assert.ok(migrated.cookies.some((cookie) => /^wimTrust-[\w-]+=[^;]+;/.test(cookie)));
    assert.ok(migrated.cookies.some((cookie) => cookie.startsWith('wimTrust=;')));
    const secondChallenge = await challenge(sharedBrowser, secondShared);
    const secondVerified = await verify(sharedBrowser, secondChallenge, codeFor(secondShared.email), true);
    assert.equal(secondVerified.status, 200);
    assert.equal((await login(sharedBrowser, firstShared)).status, 200);
    assert.equal((await login(sharedBrowser, secondShared)).status, 200);
    const { sid: studentSessionId } = jwt.decode(demoStudentToken.data.accessToken);
    await pool.query("UPDATE account_sessions SET last_active_at = now() - interval '31 minutes' WHERE id = $1", [studentSessionId]);
    assert.equal((await demoClient.request('/users/session/activity', { method: 'POST', token: demoStudentToken.data.accessToken })).status, 401);
    assert.equal((await demoClient.request('/users/refresh', { method: 'POST' })).status, 401);

    const renewedDemo = await login(demoClient, demoStudent, password, true);
    assert.equal(renewedDemo.status, 200);
    const { sid: cappedSessionId } = jwt.decode(renewedDemo.data.accessToken);
    const { rows: [cap] } = await pool.query("UPDATE account_sessions SET expires_at = now() + interval '2 hours' WHERE id = $1 RETURNING expires_at", [cappedSessionId]);
    const capped = await demoClient.request('/users/refresh', { method: 'POST' });
    assert.equal(capped.status, 200, capped.data.error);
    const cappedCookie = capped.cookies.find((cookie) => cookie.startsWith('refreshToken='));
    const cappedRefresh = jwt.decode(cappedCookie.split(';')[0].slice('refreshToken='.length));
    assert.ok(cappedRefresh.exp - cappedRefresh.iat <= 7200);
    const { rows: [capAfterRotation] } = await pool.query('SELECT expires_at FROM account_sessions WHERE id = $1', [cappedSessionId]);
    assert.deepEqual(capAfterRotation.expires_at, cap.expires_at);
    await pool.query("UPDATE account_sessions SET expires_at = now() - interval '1 second' WHERE id = $1", [cappedSessionId]);
    assert.equal((await demoClient.request('/users/me', { token: capped.data.accessToken })).status, 401);
    assert.equal((await demoClient.request('/users/refresh', { method: 'POST' })).status, 401);

    const staffRequest = (path, method, body) => adminClient.request(`/admin${path}`, { method, body, token: adminToken });
    const resendStaff = (email) => staffRequest('/upload/resend-credentials', 'POST', { email });
    const staffMail = (user) => mail.get(`${user.email}:Your Work Immersion ${user.role} login credentials`);
    const temporaryPassword = (user) => staffMail(user)?.match(/Temporary password: (.+)/)?.[1];
    const signInLinkToken = (user) => staffMail(user)?.match(/#activate=([a-f0-9]+)/)?.[1];
    const emailSetup = (client, action, body) => client.request(`/users/activation/email/${action}`, { method: 'POST', body });
    const newStaff = [];
    for (const role of ['teacher', 'coordinator']) {
      const manualEmail = `manual-${role}-${suffix}@example.com`;
      if (role === 'coordinator') rejectedDelivery.add(manualEmail);
      const manualInput = { role, email: manualEmail, employeeId: `M-${role}-${suffix}`,
        firstName: 'Manual', lastName: 'Staff', department: 'Senior High School', position: role };
      const missingPhone = await staffRequest('/users', 'POST', manualInput);
      assert.equal(missingPhone.status, 400);
      assert.equal(missingPhone.data.error, 'Phone Number is required.');
      const manual = await staffRequest('/users', 'POST', { ...manualInput, phone: '09171234567' });
      rejectedDelivery.delete(manualEmail);
      assert.equal(manual.status, 201, manual.data.error);
      ids.push(manual.data.user.id);
      assert.equal(manual.data.emailSent, role === 'teacher');
      assert.equal(manual.data.user.status, 'pending_activation');
      assert.equal(manual.data.user.password, undefined);
      assert.equal(manual.data.temporaryPassword, undefined);
      if (role === 'coordinator') {
        assert.ok(manual.data.emailError);
        assert.equal((await resendStaff(manualEmail)).data.emailSent, true);
      }
      assert.match(staffMail(manual.data.user), /Verify and continue: .*\/activate-account/);
      newStaff.push(manual.data.user);
      assert.equal((await staffRequest(`/upload/${role}s`, 'POST', {})).status, 404);
      assert.equal((await staffRequest(`/upload/template/${role}s`, 'GET')).status, 404);
    }
    const pendingStaff = await staffRequest(`/upload/staff?statusGroup=pending&search=${suffix}`, 'GET');
    assert.equal(pendingStaff.status, 200, pendingStaff.data.error);
    assert.equal(pendingStaff.data.pagination.total, newStaff.length);
    assert.deepEqual(pendingStaff.data.users.map(({ id }) => id).sort(), newStaff.map(({ id }) => id).sort());
    assert.ok(pendingStaff.data.users.every((user) => user.needs_password_setup && !Object.hasOwn(user, 'password')));
    const staffPage = await staffRequest(`/upload/staff?statusGroup=pending&search=${suffix}&limit=1&page=2`, 'GET');
    assert.equal(staffPage.data.pagination.total, newStaff.length);
    assert.equal(staffPage.data.users.length, 1);
    const coordinators = await staffRequest(`/upload/staff?role=coordinator&statusGroup=pending&search=${suffix}`, 'GET');
    assert.equal(coordinators.data.pagination.total, 1);
    assert.equal(coordinators.data.users.length, 1);
    assert.equal(coordinators.data.users[0].role, 'coordinator');
    for (const staff of newStaff) {
      const staffBrowser = browser();
      await staffBrowser.init();
      const directoryResend = () => staffRequest(`/users/${staff.id}/resend-approval`, 'POST', {});
      const setAccess = (status) => staffRequest(`/users/${staff.id}/status`, 'PATCH', { status });
      const setup = (action, body) => emailSetup(staffBrowser, action, body);
      const redeemLink = (token) => setup('open', { token, role: staff.role });
      assert.equal((await setup('open', { prepare: true })).status, 200);
      assert.equal((await directoryResend()).status, 409);
      if (staff === newStaff[0]) {
        const previousPassword = temporaryPassword(staff);
        const previousToken = signInLinkToken(staff);
        assert.equal((await setAccess('disapproved')).status, 200);
        assert.equal((await resendStaff(staff.email)).status, 404);
        const inactive = await staffRequest(`/upload/staff?search=${encodeURIComponent(staff.email)}`, 'GET');
        assert.deepEqual(inactive.data.users, []);
        const enabled = await setAccess('approved');
        assert.equal(enabled.status, 200, enabled.data.error);
        assert.equal(enabled.data.user.status, 'pending_activation');
        assert.match(enabled.data.message, /Add Users/);
        assert.equal(temporaryPassword(staff), previousPassword);
        const olderRequest = await getApprovalRecipient(staff.id);
        assert.equal((await staffRequest('/upload/resend-credentials', 'POST', { id: staff.id })).data.emailSent, true);
        assert.notEqual(temporaryPassword(staff), previousPassword);
        assert.equal((await resendTemporaryPassword(olderRequest, staff.role)).superseded, true);
        assert.ok(previousToken);
        assert.equal((await redeemLink(previousToken)).status, 400);
        assert.equal((await login(staffBrowser, staff, previousPassword)).status, 401);
      }
      if (staff.role === 'coordinator') {
        rejectedDelivery.add(staff.email);
        try {
          const failedResend = await resendStaff(staff.email);
          assert.equal(failedResend.status, 200, failedResend.data.error);
          assert.equal(failedResend.data.emailSent, false);
          assert.match(failedResend.data.message, /previous temporary password is unchanged/);
        } finally {
          rejectedDelivery.delete(staff.email);
        }
      }
      const initialPassword = temporaryPassword(staff);
      assert.ok(initialPassword);
      const signInUrl = new URL(staffMail(staff).match(/https?:\/\/\S+/)[0]);
      assert.equal(signInUrl.pathname, '/activate-account');
      assert.equal(signInUrl.searchParams.get('role'), staff.role);
      const linkToken = signInLinkToken(staff);
      assert.ok(linkToken);
      assert.equal(linkToken.includes(initialPassword), false);
      const { rows: [expiry] } = await pool.query('SELECT temporary_password_expires_at FROM users WHERE id = $1', [staff.id]);
      assert.ok(expiry.temporary_password_expires_at.getTime() > Date.now() + 71 * 3600_000);
      const permanent = { password: 'Fixture!Permanent#2026', confirmPassword: 'Fixture!Permanent#2026' };
      let signedInBrowser = staffBrowser;
      let accessToken;
      const request = (path, method, body) => signedInBrowser.request(path, { token: accessToken, method, body });
      let passwordSet;
      if (staff === newStaff[0]) {
        const opened = await redeemLink(linkToken);
        assert.equal(opened.status, 200, opened.data.error);
        const { setupId } = opened.data;
        assert.deepEqual(opened.data, { setupId, role: staff.role, termsAccepted: false });
        assert.match(opened.cookies.find((cookie) => cookie.startsWith('accountSetup=')), /HttpOnly/i);
        assert.equal(codeFor(staff.email), undefined);
        assert.equal((await request('/users/me')).status, 401);
        assert.equal((await request('/users/refresh', 'POST')).status, 401);
        assert.deepEqual((await redeemLink(linkToken)).data, opened.data);
        assert.deepEqual((await setup('open', { setupId })).data, opened.data);
        assert.equal((await setup('terms', { setupId: '0' })).status, 400);
        const phone = browser('Mozilla/5.0 (Linux; Android 15) Chrome/144.0 Mobile');
        await phone.init();
        assert.equal((await emailSetup(phone, 'open', { prepare: true })).status, 200);
        assert.equal((await emailSetup(phone, 'open', { token: linkToken })).status, 400);
        assert.equal((await emailSetup(phone, 'open', { setupId })).status, 400);
        assert.equal((await setup('finish', { setupId, ...permanent })).status, 403);
        assert.equal((await setup('terms', { setupId })).status, 200);
        assert.equal((await redeemLink(linkToken)).data.termsAccepted, true);
        passwordSet = await setup('finish', { setupId, ...permanent });
        assert.equal(passwordSet.status, 200, passwordSet.data.error);
        accessToken = passwordSet.data.accessToken;
        assert.equal((await setup('open', { setupId })).status, 400);
        assert.equal((await redeemLink(linkToken)).status, 400);
        assert.equal((await login(phone, staff, initialPassword)).status, 401);
        const phoneChallenge = await challenge(phone, staff, permanent.password);
        assert.equal((await phone.request('/users/me')).status, 401);
        assert.equal((await request('/users/me')).status, 200);
        const phoneLogin = await verify(phone, phoneChallenge, codeFor(staff.email));
        assert.equal(phoneLogin.status, 200, phoneLogin.data.error);
        assert.equal((await request('/users/me')).status, 401);
        signedInBrowser = phone;
        accessToken = phoneLogin.data.accessToken;
      } else {
        const activationChallenge = await challenge(staffBrowser, staff, ` ${initialPassword} \n`);
        const activationLogin = await verify(staffBrowser, activationChallenge, codeFor(staff.email));
        assert.equal(activationLogin.status, 200, activationLogin.data.error);
        assert.equal(activationLogin.data.user.must_change_password, true);
        accessToken = activationLogin.data.accessToken;
        assert.equal((await request('/users/me')).status, 403);
        assert.deepEqual((await request('/users/session')).data.account, { id: staff.id, status: 'pending_activation', terms_accepted: false });
        assert.equal((await request('/users/activation/set-password', 'POST', permanent)).status, 403);
        assert.equal((await request('/users/terms/accept', 'POST')).status, 200);
        assert.deepEqual((await request('/users/session')).data.account, { id: staff.id, status: 'pending_activation', terms_accepted: true });
        passwordSet = await request('/users/activation/set-password', 'POST', permanent);
      }
      assert.equal(passwordSet.status, 200, passwordSet.data.error);
      assert.equal(passwordSet.data.user.status, 'approved');
      assert.equal(passwordSet.data.user.must_change_password, false);
      if (staff === newStaff[0]) {
        const activeSession = await request('/users/session');
        assert.equal(activeSession.status, 200);
        assert.deepEqual(activeSession.data.account, { id: staff.id, status: 'approved', terms_accepted: true });
      }
      const activeStaff = await staffRequest(`/upload/staff?statusGroup=active&search=${encodeURIComponent(staff.email)}`, 'GET');
      assert.equal(activeStaff.data.users[0]?.id, staff.id);
      assert.equal(activeStaff.data.users[0]?.needs_password_setup, false);
      assert.equal((await request('/users/me')).status, 200);
      if (staff === newStaff[0]) {
        const archivePath = `/users/${staff.id}/archive`;
        const search = `search=${encodeURIComponent(staff.email)}`;
        const removed = await staffRequest(archivePath, 'PATCH', { archived: true });
        assert.equal(removed.status, 200, removed.data.error);
        assert.equal(removed.data.changed, true);
        assert.equal((await staffRequest(archivePath, 'PATCH', { archived: true })).data.changed, false);
        assert.equal((await request('/users/me')).status, 403);
        assert.equal((await setAccess('approved')).status, 409);
        assert.deepEqual((await staffRequest(`/users?${search}`, 'GET')).data.users, []);
        const archive = await staffRequest(`/users?archive=true&${search}`, 'GET');
        assert.equal(archive.data.users[0]?.id, staff.id);
        assert.ok(archive.data.users[0].admin_archived_at);
        assert.equal((await staffRequest(`/users/${staff.id}`, 'DELETE')).status, 404);
        for (const format of ['csv', 'xlsx']) {
          const file = await adminClient.request(`/admin/users/export?archive=true&${search}&format=${format}`, {
            token: adminToken, download: true,
          });
          assert.equal(file.status, 200, file.data.error);
          assert.match(file.headers.get('Content-Disposition'), new RegExp(`\\.${format}"$`));
          const workbook = xlsx.read(file.data, { type: 'buffer' });
          const [row, extra] = xlsx.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
          assert.equal(row.Email, staff.email);
          assert.equal(row.Status, 'Archived');
          assert.equal(row.Password, undefined);
          assert.equal(extra, undefined);
        }
        const restored = await staffRequest(archivePath, 'PATCH', { archived: false });
        assert.equal(restored.status, 200, restored.data.error);
        assert.equal((await staffRequest(`/users?${search}`, 'GET')).data.users[0]?.status, 'disapproved');
        assert.deepEqual((await staffRequest(`/users?archive=true&${search}`, 'GET')).data.users, []);
        assert.equal((await setAccess('approved')).status, 200);
        assert.equal((await request('/users/me')).status, 401);
      }
      assert.equal((await resendStaff(staff.email)).status, 404);
      assert.equal((await directoryResend()).status, 409);
      assert.equal((await setAccess('disapproved')).status, 200);
      assert.equal((await request('/users/me')).status, 403);
      const reactivated = await setAccess('approved');
      assert.equal(reactivated.status, 200, reactivated.data.error);
      assert.equal(reactivated.data.user.status, 'approved');
      assert.equal(mail.has(`${staff.email}:You're approved - sign in to the Work Immersion app`), false);
    }

    for (const role of ['student', 'supervisor']) {
      const user = await account(role);
      await pool.query(`UPDATE users SET status = 'pending_activation', terms_accepted = false,
        temporary_password_expires_at = now() + interval '72 hours' WHERE id = $1`, [user.id]);
      assert.equal((await sendTemporaryPasswordEmail(user, password)).emailSent, true);
      const client = browser();
      await client.init();
      assert.equal((await emailSetup(client, 'open', { prepare: true })).status, 200);
      const firstToken = signInLinkToken(user);
      const firstSetup = await emailSetup(client, 'open', { token: firstToken, role });
      assert.equal(firstSetup.status, 200, firstSetup.data.error);
      assert.equal((await resendTemporaryPassword(user, role)).emailSent, true);
      assert.equal((await emailSetup(client, 'open', { setupId: firstSetup.data.setupId })).status, 400);
      assert.equal((await emailSetup(client, 'open', { token: firstToken, role })).status, 400);

      const newToken = signInLinkToken(user);
      const secondSetup = await emailSetup(client, 'open', { token: newToken, role });
      assert.equal(secondSetup.status, 200, secondSetup.data.error);
      assert.equal(secondSetup.data.role, role);
      const { setupId } = secondSetup.data;
      if (role === 'student') {
        await pool.query("UPDATE password_reset_tokens SET expires_at = LOCALTIMESTAMP - interval '1 second' WHERE id = $1", [setupId]);
        assert.equal((await emailSetup(client, 'open', { token: newToken })).status, 400);
        assert.equal((await emailSetup(client, 'terms', { setupId })).status, 400);
      } else {
        assert.equal((await emailSetup(client, 'cancel', { setupId })).status, 200);
        assert.equal((await emailSetup(client, 'open', { token: newToken })).status, 400);
      }
    }

    const studentAccess = await account('student');
    const studentBrowser = browser();
    await studentBrowser.init();
    const studentChallenge = await challenge(studentBrowser, studentAccess);
    const studentSession = await verify(studentBrowser, studentChallenge, codeFor(studentAccess.email));
    assert.equal(studentSession.status, 200, studentSession.data.error);
    const studentToken = studentSession.data.accessToken;
    const studentStatus = (status) => staffRequest(`/users/${studentAccess.id}/status`, 'PATCH', { status });
    assert.equal((await studentStatus('disapproved')).status, 200);
    assert.equal((await studentBrowser.request('/users/me', { token: studentToken })).status, 403);
    assert.equal((await studentStatus('approved')).status, 200);
    assert.equal((await studentBrowser.request('/users/me', { token: studentToken })).status, 401);
    assert.equal((await studentBrowser.request('/users/refresh', { method: 'POST' })).status, 401);

    const periodPath = '/immersion/periods';
    const blankPeriod = await staffRequest(periodPath, 'POST', {});
    assert.equal(blankPeriod.status, 400);
    assert.match(blankPeriod.data.error, /period name/i);
    const periodName = `Period ${suffix}`;
    const createdPeriod = await staffRequest(periodPath, 'POST', {
      period_name: periodName, academic_year: '2030-2031', semester: 'First',
      start_date: '2030-07-01', end_date: '2030-07-31', is_active: false,
    });
    assert.equal(createdPeriod.status, 201, createdPeriod.data.error);
    const savedPeriod = createdPeriod.data.period;
    try {
      assert.equal(savedPeriod.period_name, periodName);
      assert.equal(savedPeriod.start_date, '2030-07-01');
      const invalidEdit = await staffRequest(`${periodPath}/${savedPeriod.id}`, 'PUT', { period_name: '' });
      assert.equal(invalidEdit.status, 400);
      const editedPeriod = await staffRequest(`${periodPath}/${savedPeriod.id}`, 'PUT', { semester: 'Second' });
      assert.equal(editedPeriod.status, 200, editedPeriod.data.error);
      assert.equal(editedPeriod.data.period.semester, 'Second');
      assert.equal(editedPeriod.data.period.period_name, periodName);
      assert.equal(editedPeriod.data.period.start_date, '2030-07-01');
    } finally {
      await pool.query('DELETE FROM immersion_periods WHERE id = $1', [savedPeriod.id]);
    }

    const { sid: adminSessionId } = jwt.decode(adminToken);
    await pool.query("UPDATE account_sessions SET last_active_at = now() - interval '16 minutes' WHERE id = $1", [adminSessionId]);
    assert.equal((await adminClient.request('/users/session', { token: adminToken })).status, 401);
    assert.equal((await adminClient.request('/users/refresh', { method: 'POST' })).status, 401);
    process.env.NODE_ENV = 'production';
    assert.equal((await demoClient.request('/users/me', { token: refreshed.data.accessToken })).status, 401);
    assert.equal((await demoClient.request('/users/refresh', { method: 'POST' })).status, 401);
    await challenge(demoClient, demoAdmin);
  } finally {
    await getIO().close();
    await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [ids]);
    await pool.end();
  }
});
