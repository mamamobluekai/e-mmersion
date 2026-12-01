// Run against an isolated local PostgreSQL database with migrations applied.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { readFileSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { Writable } = require('node:stream');

const database = new URL(process.env.DATABASE_URL || 'postgresql://invalid/invalid');
assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname) && database.pathname.endsWith('_test'),
  'DATABASE_URL must point to an isolated local *_test database.');
process.env.DB_SSL = 'false';
process.env.JWT_SECRET = 'local-integration-test-only';

const pool = require('../db');
const { ensureLoginSchema } = require('../services/deviceSessions.service');
const { generateAccessToken } = require('../utils/generateToken');
const { nowInManilaDateOnly } = require('../utils/manilaDate');
const { dateAfter } = require('../services/partnerDeploymentPolicy');
const { getStudentSchedules } = require('../controllers/teacherControllers/immersionSchedule.controller');
const { loadExcludedDates } = require('../utils/immersionDays');
const { initializeSocket, getIO } = require('../sockets');
const { getPreImmersion } = require('../services/studentJourney.service');
const { archivePeriod } = require('../services/periodArchive.service');
const { changeSupervisorArchive } = require('../services/supervisorBatchArchive.service');
const { changeFinishedRecords, listFinishedRecords } = require('../services/teacherFinishedRecords.service');
const { getPeriodAnalytics } = require('../services/adminOverview.service');
const { io: connectSocket } = require('../../client/node_modules/socket.io-client');
const xlsx = require('xlsx');
const mailer = require('../utils/mailer');
const { getActiveDocumentTypes } = require('../controllers/coordinatorControllers/regexes/requirementsHelpers');
const { globalLimiter, writeLimiter } = require('../middleware/rateLimiters');

test('bilateral deployment agreement, roster, attendance, and role scope', async (t) => {
  const deploymentMail = [];
  t.mock.method(mailer, 'sendMail', async (message) => {
    deploymentMail.push(message);
    return { sent: false, reason: 'Simulated provider failure' };
  });
  const app = require('../app');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  initializeSocket(server);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const health = await fetch(`${base}/health`);
  await health.json();
  const cookie = health.headers.getSetCookie().find((value) => value.startsWith('csrfToken=')).split(';')[0];
  const csrf = cookie.slice('csrfToken='.length);
  const tag = randomUUID();
  const finishedFileName = `finished-record-${tag}.txt`;
  const finishedFilePath = join(__dirname, '../uploads/requirements', finishedFileName);
  const today = nowInManilaDateOnly();
  const seventh = dateAfter(today, 7);
  const prefix = '/partner-deployments';
  const { holidays } = await loadExcludedDates(null, null);
  const weekdays = Array.from({ length: 40 }, (_, index) => dateAfter(seventh, index))
    .filter((date) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()) && !holidays.has(date));

  async function query(sql, params = []) {
    return (await pool.query(sql, params)).rows[0];
  }
  async function user(role, alias, period) {
    const account = await query(`INSERT INTO users (email,password,role,status,terms_accepted,immersion_period_id)
      VALUES ($1,'test-only',$2,'approved',true,$3) RETURNING id, email, role`, [`${alias}-${tag}@example.test`, role, period]);
    return withSession(account);
  }
  async function withSession(account) {
    const deviceId = randomUUID();
    const sid = randomUUID();
    await query("INSERT INTO account_devices (id, user_id, registration_hash, info) VALUES ($1::uuid, $2, $1::uuid::text, '{}')",
      [deviceId, account.id]);
    await query(`INSERT INTO account_sessions (id, user_id, device_id, expires_at, authentication_method)
      VALUES ($1, $2, $3, now() + interval '1 hour', 'otp')`, [sid, account.id, deviceId]);
    return { ...account, sid };
  }
  async function call(actor, path, method = 'GET', body, expected = 200, role = actor.role) {
    const token = generateAccessToken(actor);
    const response = await fetch(`${base}/${role}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    if (expected !== null) assert.equal(response.status, expected, JSON.stringify(data));
    return expected === null ? response.status : data;
  }
  try {
    await ensureLoginSchema();
    const period = await query(`INSERT INTO immersion_periods (period_name, academic_year, semester, start_date, end_date, required_hours)
      VALUES ($1, 'test', 'test', $2, $3, 80) RETURNING id`, [tag, today, dateAfter(today, 75)]);
    const school = await user('coordinator', 'coordinator', period.id);
    const host = await user('supervisor', 'supervisor', period.id);
    const outsider = await user('supervisor', 'outsider', period.id);
    const teacherAccount = await user('teacher', 'teacher', period.id);
    await query("INSERT INTO coordinators (user_id,first_name,last_name,school,department) VALUES ($1,'School','Test','Test High School','Senior High School')", [school.id]);
    const secondTeacherAccount = await user('teacher', 'second-teacher', period.id);
    const outsideTeacherAccount = await user('teacher', 'outside-teacher', period.id);
    const outsideSchool = await user('coordinator', 'outside-coordinator', period.id);
    const teacher = await query("INSERT INTO teachers (user_id,first_name,last_name) VALUES ($1,'Teacher','Test') RETURNING id", [teacherAccount.id]);
    const secondTeacher = await query("INSERT INTO teachers (user_id,first_name,last_name) VALUES ($1,'Teacher','Two') RETURNING id", [secondTeacherAccount.id]);
    await query("INSERT INTO teachers (user_id,first_name,last_name) VALUES ($1,'Teacher','Outside')", [outsideTeacherAccount.id]);
    for (const account of [host, outsider]) {
      await query("INSERT INTO supervisors (user_id,first_name,last_name,company_name) VALUES ($1,'Supervisor','Test',$2)",
        [account.id, account.email]);
    }
    const partner = await query("INSERT INTO partner_institutions (name,address) VALUES ($1,'Main office') RETURNING id", [tag]);
    const empty = await query("INSERT INTO partner_institutions (name, industry) VALUES ($1, 'Finance') RETURNING id, name", [`${tag} Unassigned`]);
    const eligible = [];
    const studentsById = new Map();
    await getPreImmersion(0);
    for (const [index, status] of ['Approved', 'Approved', 'Submitted', 'Approved'].entries()) {
      const account = await user('student', `student-${index}`, period.id);
      const student = await query(`INSERT INTO students (user_id,first_name,last_name,track_strand)
        VALUES ($1,'Student',$2,'STEM') RETURNING id`, [account.id, String(index)]);
      const submission = await query('INSERT INTO student_requirement_submissions (student_id,user_id,status,progress) VALUES ($1,$2,$3,100) RETURNING id',
        [student.id, account.id, status]);
      if (index !== 2) await query(`INSERT INTO student_requirement_statuses (submission_id,document_type_id,status)
        SELECT $1,id,'APPROVED' FROM document_types WHERE COALESCE(is_active,true)`, [submission.id]);
      eligible.push(student.id);
      studentsById.set(student.id, account);
    }
    const monitoringAdmin = await user('admin', 'monitoring-admin', period.id);
    const profileChangesPath = '/profile/change-requests';
    const inbox = '/profile-change-requests';
    const profileChange = (actor, body, expected = 201) => call(actor, profileChangesPath, 'POST', body, expected, 'users');
    const decideChange = (id, body, expected = 200) => call(monitoringAdmin, `${inbox}/${id}`, 'PATCH', body, expected);
    const requestPhone = { field: 'phone', value: '0917 555 0198', reason: 'New contact number' };
    const requestStudent = studentsById.get(eligible[0]);
    assert.equal((await call(requestStudent, profileChangesPath, 'GET', undefined, 200, 'users')).current.phone, '');
    const { request: phoneRequest } = await profileChange(requestStudent, requestPhone);
    await profileChange(requestStudent, requestPhone, 409);
    assert.equal((await call(teacherAccount, profileChangesPath, 'GET', undefined, 200, 'users')).requests.length, 0);
    assert.ok((await call(monitoringAdmin, inbox)).requests.some(({ id, reason }) => id === phoneRequest.id && reason === requestPhone.reason));
    await call(teacherAccount, `${inbox}/${phoneRequest.id}`, 'PATCH', { decision: 'approved' }, 403, 'admin');
    await decideChange(phoneRequest.id, { decision: 'approved' });
    assert.equal((await call(requestStudent, profileChangesPath, 'GET', undefined, 200, 'users')).submittedToday, true);
    const requestName = { field: 'name', value: { first_name: 'New', last_name: 'Student' }, reason: 'Name correction' };
    const blocked = await profileChange(requestStudent, requestName, 409);
    assert.match(blocked.error, /already sent a profile change request today/);
    await query(`UPDATE profile_change_requests SET created_at =
      (date_trunc('day', now() AT TIME ZONE 'Asia/Manila') AT TIME ZONE 'Asia/Manila') - interval '1 second' WHERE id = $1`, [phoneRequest.id]);
    assert.equal((await call(requestStudent, profileChangesPath, 'GET', undefined, 200, 'users')).submittedToday, false);
    await decideChange(phoneRequest.id, { decision: 'approved' }, 409);
    assert.deepEqual(await query('SELECT u.phone, s.contact_number FROM users u JOIN students s ON s.user_id = u.id WHERE u.id = $1', [requestStudent.id]),
      { phone: requestPhone.value, contact_number: requestPhone.value });
    const { request: schoolNameRequest } = await profileChange(school, { field: 'name', value: { first_name: 'School', last_name: 'New' }, reason: 'Correction' });
    await decideChange(schoolNameRequest.id, { decision: 'denied', note: 'Please provide supporting information.' });
    const { request: teacherNameRequest } = await profileChange(outsideTeacherAccount, { field: 'name', value: { first_name: 'Teacher', last_name: 'Updated' }, reason: 'Correction' });
    await decideChange(teacherNameRequest.id, { decision: 'approved' });
    assert.equal((await query('SELECT last_name FROM teachers WHERE user_id = $1', [outsideTeacherAccount.id])).last_name, 'Updated');
    const emailUser = await user('supervisor', 'email-profile', period.id);
    await query("INSERT INTO supervisors (user_id, first_name, last_name, company_name) VALUES ($1, 'Email', 'Fixture', 'Test')", [emailUser.id]);
    await profileChange(emailUser, { field: 'email', value: teacherAccount.email, reason: 'New email' }, 409);
    const newEmail = `edited-${tag}@example.test`;
    const { request: emailRequest } = await profileChange(emailUser, { field: 'email', value: newEmail.toUpperCase(), reason: 'New email' });
    await decideChange(emailRequest.id, { decision: 'approved' }, 400);
    await decideChange(emailRequest.id, { decision: 'approved', emailConfirmed: true });
    assert.equal((await query('SELECT email FROM users WHERE id = $1', [emailUser.id])).email, newEmail);
    assert.ok((await query('SELECT ended_at FROM account_sessions WHERE user_id = $1', [emailUser.id])).ended_at);
    const exportNumber = '000013579246';
    await query('UPDATE students SET student_number = $2, has_special_needs = true WHERE id = $1', [eligible[0], exportNumber]);
    await query("UPDATE students SET student_number = $2, has_special_needs = true, track_strand = 'ABM' WHERE id = $1",
      [eligible[2], '000013579247']);
    await query("UPDATE coordinators SET strand = 'STEM' WHERE user_id = $1", [school.id]);
    const exportPaths = ['/students/all/export', '/students/special/export', '/submissions/export'];
    const files = [];
    for (const path of exportPaths) {
      if (path !== '/submissions/export') await call(teacherAccount, path, 'GET', undefined, 403, 'coordinator');
      const response = await fetch(`${base}/coordinator${path}?search=${exportNumber}`, {
        headers: { Authorization: `Bearer ${generateAccessToken(school)}` },
      });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /spreadsheetml\.sheet/);
      assert.match(response.headers.get('content-disposition'), /attachment.*\.xlsx/);
      assert.match(response.headers.get('cache-control'), /no-store/);
      const book = xlsx.read(Buffer.from(await response.arrayBuffer()));
      const sheet = book.Sheets[book.SheetNames[0]];
      const rows = xlsx.utils.sheet_to_json(sheet);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]['Student ID'], exportNumber);
      if (path === '/students/special/export') {
        assert.deepEqual(xlsx.utils.sheet_to_json(sheet, { header: 1 })[0], ['Student', 'Student ID', 'Section', 'Strand']);
      }
      const csv = await fetch(`${base}/coordinator${path}?search=${exportNumber}&format=csv`, {
        headers: { Authorization: `Bearer ${generateAccessToken(school)}` },
      });
      assert.equal(csv.status, 200);
      assert.match(csv.headers.get('content-type'), /^text\/csv/);
      assert.match(csv.headers.get('content-disposition'), /attachment.*\.csv/);
      const csvBook = xlsx.read(await csv.text(), { type: 'string', raw: true });
      const csvSheet = csvBook.Sheets[csvBook.SheetNames[0]];
      const csvRows = xlsx.utils.sheet_to_json(csvSheet);
      assert.equal(csvRows.length, 1);
      assert.equal(csvRows[0]['Student ID'], exportNumber);
      assert.deepEqual(xlsx.utils.sheet_to_json(csvSheet, { header: 1 })[0],
        xlsx.utils.sheet_to_json(sheet, { header: 1 })[0]);
      files.push(rows[0]);
    }
    assert.equal(files[0]['Requirements Completed'], 'Yes');
    assert.equal(files[2].Status, 'Completed');
    assert.equal(typeof files[2]['Requirements Submitted'], 'number');
    for (const path of exportPaths.slice(1)) {
      const response = await fetch(`${base}/coordinator${path}?search=000013579247`, {
        headers: { Authorization: `Bearer ${generateAccessToken(school)}` },
      });
      assert.equal(response.status, 200);
      const book = xlsx.read(Buffer.from(await response.arrayBuffer()));
      assert.equal(xlsx.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]).length, 0);
    }
    await query("UPDATE coordinators SET strand = NULL WHERE user_id = $1", [school.id]);
    await query("UPDATE students SET student_number = NULL, has_special_needs = false, track_strand = 'STEM' WHERE id = ANY($1::int[])",
      [[eligible[0], eligible[2]]]);
    const completedStudent = studentsById.get(eligible[0]);
    const pendingStudent = studentsById.get(eligible[2]);
    const directory = await call(monitoringAdmin, `/monitoring/student?search=${tag}`);
    assert.equal(directory.profiles.find(({ id }) => id === completedStudent.id).requirements.status, 'Completed');
    assert.equal(directory.profiles.find(({ id }) => id === pendingStudent.id).requirements.status, 'Pending review');
    await call(school, `/monitoring/student/${completedStudent.id}`, 'GET', undefined, 403, 'admin');

    const completedRecord = await call(monitoringAdmin, `/monitoring/student/${completedStudent.id}`);
    const completedRequirements = completedRecord.details.journey.requirements;
    assert.equal(completedRequirements.displayStatus, 'Completed');
    assert.ok(completedRequirements.checklist.length > 0);
    assert.ok(completedRequirements.checklist.every(({ status }) => status === 'APPROVED'));
    assert.equal(completedRequirements.approved, completedRequirements.total);

    const { id: pendingSubmissionId } = await query(`UPDATE student_requirement_submissions SET status = 'Hold'
      WHERE student_id = $1 RETURNING id`, [eligible[2]]);
    const { rows: requirementTypes } = await pool.query('SELECT id FROM document_types WHERE COALESCE(is_active, true) ORDER BY id LIMIT 2');
    await query(`INSERT INTO student_requirement_statuses (submission_id, document_type_id, status)
      VALUES ($1, $2, 'NEEDS REVISION'), ($1, $3, 'RESUBMITTED - AWAITING REVIEW')`,
    [pendingSubmissionId, requirementTypes[0].id, requirementTypes[1].id]);
    const heldRecord = await call(monitoringAdmin, `/monitoring/student/${pendingStudent.id}`);
    const heldRequirements = heldRecord.details.journey.requirements;
    assert.equal(heldRequirements.displayStatus, 'On hold');
    assert.ok(heldRequirements.checklist.some(({ status }) => status === 'NEEDS REVISION'));
    assert.ok(heldRequirements.checklist.some(({ status }) => status === 'RESUBMITTED - AWAITING REVIEW'));
    assert.ok(heldRequirements.checklist.some(({ status }) => status === 'Missing'));
    assert.ok(heldRequirements.checklist.every((item) => Object.keys(item).sort().join() === 'id,name,status'));
    await query('DELETE FROM student_requirement_statuses WHERE submission_id = $1', [pendingSubmissionId]);
    await query("UPDATE student_requirement_submissions SET status = 'Submitted' WHERE id = $1", [pendingSubmissionId]);

    const listing = await call(school, `${prefix}/partners?search=${tag}`);
    assert.ok(listing.partners.some((item) => item.id === empty.id && item.request_count === 0));
    const registerSupervisor = (institution, account) => query(`
      INSERT INTO partner_institution_supervisor_history
        (institution_id, supervisor_user_id, supervisor_first_name, supervisor_last_name, supervisor_email)
      VALUES ($1,$2,'Supervisor','Test',$3)`, [institution.id, account.id, account.email]);
    await registerSupervisor(partner, host);
    await pool.query(readFileSync(join(__dirname, '../db/migrations/065_supervisor_workplace_profiles.sql'), 'utf8'));
    const profiles = '/workplace-profile';
    const initialProfiles = await call(host, profiles, 'GET', undefined, 200, 'supervisor');
    assert.equal(initialProfiles.institution.id, partner.id);
    assert.equal(initialProfiles.supervisor.email, host.email);
    await call(pendingStudent, profiles, 'GET', undefined, 403, 'supervisor');
    assert.equal((await call(outsider, profiles, 'GET', undefined, 200, 'supervisor')).institution, null);
    const workplaceDetails = { workplace_website: 'https://example.test', immersion_notes: 'Bring your work log.' };
    const workplacePath = `${profiles}/institutions/${partner.id}`;
    const coverPath = workplacePath + '/cover';
    const coverStorage = require('../db/cloudinary').uploader;
    const originalCoverUpload = coverStorage.upload_stream;
    const originalCoverDestroy = coverStorage.destroy;
    const coverIds = [];
    const discardedCovers = [];
    let rejectCover = false;
    coverStorage.upload_stream = ({ public_id }, callback) => new Writable({
      write(chunk, encoding, done) { done(); },
      final(done) {
        coverIds.push(public_id);
        callback(rejectCover ? new Error('Image rejected') : null, { secure_url: `https://res.cloudinary.com/fixture/image/upload/${public_id}.jpg` });
        done();
      },
    });
    coverStorage.destroy = async (id) => { discardedCovers.push(id); };
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS2kAAAAASUVORK5CYII=', 'base64');
    async function sendCover(actor, expected, bytes = image) {
      const body = new FormData();
      body.append('cover', new Blob([bytes], { type: 'image/png' }), 'cover.png');
      const response = await fetch(`${base}/supervisor${coverPath}`, { method: 'PUT', body,
        headers: { Authorization: `Bearer ${generateAccessToken(actor)}`, Cookie: cookie, 'X-CSRF-Token': csrf } });
      const data = await response.json();
      assert.equal(response.status, expected, JSON.stringify(data));
      return data;
    }
    try {
      assert.equal(initialProfiles.institution.cover_photo_url, null);
      await sendCover(school, 403);
      await sendCover(outsider, 404);
      await sendCover(host, 400, Buffer.from('not an image'));
      await sendCover(host, 413, Buffer.alloc(5 * 1024 * 1024 + 1));
      assert.deepEqual(coverIds, []);
      const firstCover = (await sendCover(host, 200)).institution;
      assert.equal((await call(host, profiles)).institution.cover_photo_url, firstCover.cover_photo_url);
      assert.equal((await call(school, '/partner-institutions')).institutions.find(({ id }) => id === partner.id).cover_photo_url,
        firstCover.cover_photo_url);
      rejectCover = true;
      await sendCover(host, 502);
      assert.equal((await call(host, profiles)).institution.cover_photo_url, firstCover.cover_photo_url);
      rejectCover = false;
      const replacement = (await sendCover(host, 200)).institution;
      assert.notEqual(replacement.cover_photo_url, firstCover.cover_photo_url);
      assert.deepEqual(discardedCovers, [coverIds[0]]);
    } finally {
      coverStorage.upload_stream = originalCoverUpload;
      coverStorage.destroy = originalCoverDestroy;
    }
    await call(outsider, workplacePath, 'PUT', workplaceDetails, 404, 'supervisor');
    await call(host, workplacePath, 'PUT', { ...workplaceDetails, workplace_website: 'ftp://example.test' }, 400, 'supervisor');
    await call(host, workplacePath, 'PUT', { name: empty.name.toUpperCase() }, 409, 'supervisor');
    await call(host, workplacePath, 'PUT', { address: ' ' }, 400, 'supervisor');
    const editedInstitution = { name: `${tag} Profile`, industry: 'Education', address: 'Training office', description: 'Workplace training.' };
    await call(host, workplacePath, 'PUT', { ...workplaceDetails, ...editedInstitution }, 200, 'supervisor');
    const supervisorDetails = { office_hours: 'Weekdays, 9 AM to 4 PM', professional_bio: 'Workplace training supervisor.' };
    await call(host, profiles, 'PUT', supervisorDetails, 200, 'supervisor');
    const persistedProfiles = await call(host, profiles, 'GET', undefined, 200, 'supervisor');
    for (const [field, value] of Object.entries(editedInstitution)) assert.equal(persistedProfiles.institution[field], value);
    const company = await query('SELECT company_name, company_address FROM supervisors WHERE user_id = $1', [host.id]);
    assert.deepEqual(company, { company_name: editedInstitution.name, company_address: editedInstitution.address });
    assert.equal(persistedProfiles.institution.workplace_website, workplaceDetails.workplace_website);
    assert.equal(persistedProfiles.institution.immersion_notes, workplaceDetails.immersion_notes);
    assert.equal(persistedProfiles.supervisor.office_hours, supervisorDetails.office_hours);
    assert.equal(persistedProfiles.supervisor.professional_bio, supervisorDetails.professional_bio);
    const { name: originalName, industry: originalIndustry, address: originalAddress } = initialProfiles.institution;
    await call(host, workplacePath, 'PUT', { name: originalName, industry: originalIndustry, address: originalAddress, description: '' }, 200, 'supervisor');
    const legacyBatch = await query(`INSERT INTO teacher_batches (coordinator_id, teacher_id, supervisor_id, batch_label, immersion_period_id)
      SELECT id, $2, $3, 'Legacy batch', $4 FROM coordinators WHERE user_id = $1 RETURNING id`, [school.id, teacher.id, host.id, period.id]);
    const legacy = await query(`INSERT INTO deployment_requests (coordinator_id, supervisor_id, batch_label, num_students, direction, teacher_batch_id)
      VALUES ($1, $2, 'Legacy request', 1, 'coordinator_to_supervisor', $3) RETURNING id`, [school.id, host.id, legacyBatch.id]);
    await query('INSERT INTO deployment_request_students (deployment_request_id, student_id) VALUES ($1, $2)', [legacy.id, studentsById.get(eligible[3]).id]);
    await query('INSERT INTO teacher_batch_students (teacher_batch_id, student_id) VALUES ($1, $2)', [legacyBatch.id, eligible[3]]);
    await query(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status) VALUES ($1, $2, $3, 'absent')`,
      [eligible[3], legacyBatch.id, today]);
    const previousPartner = await query(
      'INSERT INTO partner_institutions (name) VALUES ($1) RETURNING id', [`${tag} Previous workflow`]);
    // Restore the pre-agreement schema for this fixture before rerunning migration 045.
    await pool.query('ALTER TABLE deployment_requests DROP CONSTRAINT IF EXISTS deployment_requests_agreement_state');
    const previousRequest = await query(`
      INSERT INTO deployment_requests (
        coordinator_id, supervisor_id, batch_label, num_students, direction, status,
        workflow_version, partner_institution_id, teacher_id, immersion_period_id, proposal, confirmed_schedule
      ) VALUES ($1,$2,'Previous partner request',1,'coordinator_to_supervisor','approved',2,$3,$4,$5,$6,$7)
      RETURNING id`,
    [school.id, host.id, previousPartner.id, teacher.id, period.id,
      { start: weekdays[0], end: weekdays[1], dates: weekdays.slice(0, 2), capacity: 1, teacher_ids: [teacher.id] },
      { start: weekdays[0], end: weekdays[1], dates: weekdays.slice(0, 2), capacity: 1 }]);
    await pool.query(readFileSync(join(__dirname, '../db/migrations/045_deployment_agreements.sql'), 'utf8'));
    assert.ok(await query('SELECT 1 FROM retired_deployment_requests WHERE original_request_id = $1', [legacy.id]));
    assert.ok(await query('SELECT 1 FROM student_attendance WHERE teacher_batch_id = $1', [legacyBatch.id]));
    assert.ok(await query('SELECT 1 FROM teacher_batches WHERE id = $1 AND archived_at IS NOT NULL', [legacyBatch.id]));
    const transitioned = await query(
      'SELECT status, original_proposal, confirmed_schedule FROM deployment_requests WHERE id = $1', [previousRequest.id]);
    assert.equal(transitioned.status, 'changes_requested');
    assert.ok(transitioned.original_proposal);
    assert.equal(transitioned.confirmed_schedule, null);
    assert.equal((await call(studentsById.get(eligible[3]), '/placement/me')).placement, null);
    assert.equal((await call(teacherAccount, '/teacher-batches/me', 'GET', undefined, 200, 'coordinator')).batches.length, 0);
    const proposal = { partner_id: partner.id, teacher_ids: [teacher.id, secondTeacher.id],
      start: weekdays[0], end: weekdays[3], capacity: 2, strands: ['STEM'], worksite: 'Main office', notes: 'Report to reception',
      student_ids: eligible.slice(0, 2), creation_key: randomUUID() };
    const create = async (overrides = {}) => {
      const result = await call(school, prefix, 'POST', { ...proposal, creation_key: randomUUID(), ...overrides });
      return prefix + '/' + result.id;
    };
    const read = (actor, path) => call(actor, path);
    const amend = (actor, path, action, body, expected) => call(actor, path + '/' + action, 'PUT', body, expected);
    const stagePartners = async (stage, requestingStage = '') =>
      (await read(school, `${prefix}/partners?search=${tag}&stage=${stage}&requesting_stage=${requestingStage}`)).partners;
    const includesPartner = (items) => items.some(({ id }) => id === partner.id);
    const requestingPartner = async () => (await stagePartners('requesting')).find(({ id }) => id === partner.id);
    const supervisorRequests = async (stage) => (await read(host, `${prefix}?requesting_stage=${stage}`)).requests;
    assert.ok(includesPartner(await stagePartners('no_request')));
    await call(school, prefix, 'POST', { ...proposal, teacher_ids: [] }, 400);
    await call(school, prefix, 'POST', { ...proposal, student_ids: [eligible[0], eligible[0]] }, 400);
    await call(school, prefix, 'POST', { ...proposal, student_ids: [eligible[2]] }, 409);
    await call(school, prefix, 'POST', { ...proposal, capacity: 1 }, 409);
    const rejected = await create({ student_ids: [] });
    await amend(host, rejected, 'review', { revision: null, status: 'rejected', reason: 'Site unavailable' }, 409);
    await amend(host, rejected, 'review', { revision: 0, status: 'rejected', reason: 'Site unavailable' });
    assert.equal((await read(school, rejected)).request.status, 'rejected');
    assert.ok(includesPartner(await stagePartners('no_request')));
    const cancelled = await create({ student_ids: [] });
    const submittedRequest = (await read(school, cancelled)).request;
    assert.equal((await requestingPartner()).open_request_id, submittedRequest.id);
    await amend(school, cancelled, 'cancel', { revision: 0, reason: 'School request withdrawn' });
    assert.equal((await read(host, cancelled)).request.status, 'cancelled');
    assert.equal(await requestingPartner(), undefined);
    assert.ok(includesPartner(await stagePartners('no_request')));
    const abandonedDraft = await create({ draft: true, start: '', capacity: '', student_ids: [] });
    const abandonedRequest = (await read(school, abandonedDraft)).request;
    await call(host, abandonedDraft, 'GET', undefined, 404);
    assert.equal((await requestingPartner()).open_request_id, abandonedRequest.id);
    await amend(school, abandonedDraft, 'cancel', { revision: abandonedRequest.revision, reason: 'Draft withdrawn' });
    assert.equal((await read(school, abandonedDraft)).request.status, 'cancelled');
    assert.equal(await requestingPartner(), undefined);
    assert.ok(includesPartner(await stagePartners('no_request')));
    const cancelledHistory = await read(school, `${prefix}?status=cancelled`);
    assert.ok(cancelledHistory.requests.some(({ id }) => id === submittedRequest.id));
    assert.ok(cancelledHistory.requests.some(({ id }) => id === abandonedRequest.id));
    assert.ok(cancelledHistory.requests.every(({ status }) => status === 'cancelled'));
    const closedPath = `${prefix}?requesting_stage=closed`;
    const closedHistory = (await read(school, closedPath)).requests;
    assert.ok(closedHistory.some(({ status, reason }) => status === 'rejected' && reason === 'Site unavailable'));
    assert.ok(closedHistory.some(({ id, reason }) => id === submittedRequest.id && reason === 'School request withdrawn'));
    assert.deepEqual((await read(outsideSchool, closedPath)).requests, []);
    const draft = await create({ draft: true, start: '', capacity: '', student_ids: [], worksite: 'Alternate address' });
    const draftRequest = (await read(school, draft)).request;
    assert.equal(draftRequest.status, 'draft');
    assert.equal(draftRequest.proposal.worksite, 'Main office');
    assert.equal((await requestingPartner()).open_request_id, draftRequest.id);
    assert.ok(includesPartner(await stagePartners('requesting', 'in_progress')));
    assert.equal((await supervisorRequests('in_progress')).some(({ id }) => id === draftRequest.id), false);
    assert.equal(includesPartner(await stagePartners('no_request')), false);
    await call(host, draft, 'GET', undefined, 404);
    await amend(school, draft, 'finalize', { revision: 0 }, 409);
    await amend(school, draft, 'resubmit', { ...proposal, revision: 0, draft: true });
    await amend(school, draft, 'resubmit', { ...proposal, revision: 1, worksite: 'Alternate address' });
    const submitted = (await read(school, draft)).request.proposal;
    assert.equal(submitted.worksite, 'Main office');
    assert.equal(submitted.end, weekdays[9]);
    assert.equal(submitted.dates.length, 10);
    assert.equal(submitted.required_hours, 80);
    assert.equal(submitted.daily_hours, 8);
    assert.equal((await read(host, draft)).request.status, 'pending');
    assert.ok(includesPartner(await stagePartners('requesting', 'in_progress')));
    assert.ok((await supervisorRequests('in_progress')).some(({ id }) => id === draftRequest.id));
    await call(outsider, draft, 'GET', undefined, 404);
    await call(outsideSchool, draft, 'GET', undefined, 404);
    await amend(school, draft, 'review', { revision: 2, status: 'approved' }, 404);
    await amend(host, draft, 'schedule', { revision: 2 }, 404);
    await amend(host, draft, 'review', { revision: 2, status: 'counterproposal', start: weekdays[1], capacity: 2, reason: 'Site unavailable on first date' });
    let result = await read(school, draft);
    assert.equal(result.request.status, 'pending_coordinator_agreement');
    assert.equal(result.request.requesting_stage, 'changes_requested');
    assert.ok(includesPartner(await stagePartners('requesting', 'changes_requested')));
    assert.equal(includesPartner(await stagePartners('requesting', 'in_progress')), false);
    assert.ok((await supervisorRequests('changes_requested')).some(({ id }) => id === draftRequest.id));
    assert.equal((await supervisorRequests('in_progress')).some(({ id }) => id === draftRequest.id), false);
    assert.equal(result.request.counterproposal.start, weekdays[1]);
    assert.equal(result.request.counterproposal.end, weekdays[10]);
    assert.equal(result.request.counterproposal.dates.length, 10);
    assert.equal(result.request.confirmed_schedule, null);
    await amend(school, draft, 'counterproposal-decision', { revision: 3, decision: 'reject', reason: 'Transport unavailable' });
    assert.equal((await read(school, draft)).request.status, 'changes_requested');
    assert.ok(includesPartner(await stagePartners('requesting', 'changes_requested')));
    await amend(school, draft, 'resubmit', { ...proposal, revision: 4 });
    assert.ok(includesPartner(await stagePartners('requesting', 'in_progress')));
    assert.ok((await supervisorRequests('in_progress')).some(({ id }) => id === draftRequest.id));
    await amend(host, draft, 'review', { revision: 5, status: 'counterproposal', start: weekdays[0], capacity: 1, reason: 'Fewer available places' });
    await amend(school, draft, 'counterproposal-decision', { revision: 6, decision: 'accept' }, 409);
    await amend(school, draft, 'counterproposal-decision', { revision: 6, decision: 'accept', student_ids: [eligible[0]] });
    result = await read(school, draft);
    assert.equal(result.request.status, 'approved');
    assert.ok((await supervisorRequests('history')).some(({ id }) => id === draftRequest.id));
    assert.equal(result.request.agreement.coordinator_id, school.id);
    assert.equal(result.request.agreement.supervisor_id, host.id);
    assert.equal(result.request.original_proposal.end, weekdays[9]);
    assert.equal(result.request.confirmed_schedule.capacity, 1);
    assert.equal(result.request.confirmed_schedule.required_hours, 80);
    assert.equal(result.request.confirmed_schedule.daily_hours, 8);
    assert.equal(result.request.teacher_batch_id, null);
    assert.ok(includesPartner(await stagePartners('approved')));
    assert.equal(includesPartner(await stagePartners('completed')), false);
    const approvedPartners = await read(school, `${prefix}/partners?search=${tag}`);
    assert.equal(approvedPartners.partners.find(({ id }) => id === partner.id).active_request_id, result.request.id);
    assert.equal((await read(school, `${prefix}/partners/${partner.id}`)).partner.active_request_id, result.request.id);
    const preferenceStudent = studentsById.get(eligible[2]);
    const requirementForm = await call(preferenceStudent, '/requirements/me');
    assert.ok(requirementForm.partnerInstitutions.some(({ id }) => id === partner.id));
    await call(preferenceStudent, '/requirements/me', 'PUT', { preferred_partner_institution_id: partner.id + 99999 }, 400);
    await call(preferenceStudent, '/requirements/me', 'PUT', { preferred_partner_institution_id: partner.id });
    assert.equal((await query('SELECT preferred_partner_institution_id FROM students WHERE id = $1', [eligible[2]])).preferred_partner_institution_id, partner.id);
    const approvedPreferenceStudent = studentsById.get(eligible[3]);
    await call(approvedPreferenceStudent, '/requirements/me/partner-preference', 'PUT', { preferred_partner_institution_id: partner.id });
    assert.equal((await call(approvedPreferenceStudent, '/requirements/me/status')).submission.status, 'Approved');
    const prioritized = await read(school, draft + '/assignment-candidates');
    assert.equal(prioritized.remaining, 1);
    assert.equal(typeof prioritized.remaining_by_strand, 'object');
    assert.equal(prioritized.students[0].id, eligible[3]);
    assert.equal(prioritized.students[0].preferred_match, true);
    assert.ok(prioritized.students.some(({ id }) => id === eligible[1]));
    assert.equal(prioritized.students.some(({ id }) => id === eligible[2]), false);
    await call(school, prefix, 'POST', { ...proposal, creation_key: randomUUID(), student_ids: [] }, 409);
    await amend(school, draft, 'finalize', { revision: 7, student_ids: eligible.slice(0, 2) }, 409);
    await amend(school, draft, 'finalize', { revision: 7, student_ids: [eligible[2]] }, 409);
    await amend(school, draft, 'finalize', { revision: 7 });
    result = await read(school, draft);
    assert.equal(result.request.teacher_batch_id, null);
    assert.equal(includesPartner(await stagePartners('approved')), false);
    const pendingPlacement = await call(studentsById.get(eligible[0]), '/placement/me');
    assert.equal(pendingPlacement.assignment.status, 'pending');
    assert.equal(pendingPlacement.assignment.cover_photo_url, persistedProfiles.institution.cover_photo_url);
    await amend(outsider, draft, 'review-students', { revision: 8, decisions: [{ student_id: eligible[0], status: 'accepted' }] }, 404);
    await amend(host, draft, 'review-students', { revision: 8, decisions: [{ student_id: eligible[0], status: 'accepted' }] });
    result = await read(school, draft);
    assert.equal(result.request.teacher_batch_id, null);
    assert.ok((await stagePartners('completed')).some(({ deployment_request_id }) => deployment_request_id === result.request.id));
    assert.equal(includesPartner(await stagePartners('approved')), false);
    const student = studentsById.get(eligible[0]);
    assert.deepEqual(await getStudentSchedules(eligible[0]), []);
    assert.equal((await call(student, '/placement/me')).assignment.status, 'accepted');
    assert.equal((await call(student, '/journey')).stages.immersion, 'locked');
    assert.deepEqual((await call(teacherAccount, '/teacher-partner-institutions/me', 'GET', undefined, 200, 'coordinator')).institutions, []);
    const teacherPartnerPath = `/teacher-partner-institutions/${partner.id}`;
    const teacherPartner = (actor, status = 200) => call(actor, teacherPartnerPath, 'GET', undefined, status, 'coordinator');
    await teacherPartner(teacherAccount, 403);
    assert.deepEqual((await call(host, '/batches')).batches, []);
    const firstSelection = { request_ids: [result.request.id], creation_key: randomUUID() };
    deploymentMail.length = 0;
    const { batch: firstBatch } = await call(school, prefix + '/batches', 'POST', firstSelection);
    assert.equal(firstBatch.name, 'BATCH - 1');
    assert.deepEqual((await call(school, prefix + '/batches', 'POST', firstSelection)).batch, firstBatch);
    await call(school, prefix + '/batches', 'POST', { ...firstSelection, creation_key: randomUUID() }, 409);
    assert.deepEqual(deploymentMail.map(({ to }) => to), [student.email]);
    assert.ok(deploymentMail[0].text.includes(tag));
    assert.ok(deploymentMail[0].text.includes(firstBatch.name));
    assert.ok(deploymentMail[0].text.includes(new Intl.DateTimeFormat('en-PH', { dateStyle: 'long', timeZone: 'UTC' })
      .format(new Date(weekdays[0]))));
    assert.deepEqual((await read(outsideSchool, prefix + '/batches')).batches, []);
    assert.equal(includesPartner(await stagePartners('completed')), false);
    result = await read(school, draft);
    const batch = result.request.teacher_batch_id;
    assert.equal(result.request.coordinator_batch_id, firstBatch.id);
    assert.equal((await call(student, '/journey')).stages.immersion, 'active');
    assert.deepEqual(result.roster.map(({ id }) => id), [eligible[0]]);
    assert.deepEqual((await call(host, '/batches')).batches[0].confirmed_schedule.dates, weekdays.slice(0, 10));
    assert.deepEqual((await call(host, '/batches/' + batch + '/attendance')).dates, weekdays.slice(0, 10));
    await call(outsider, '/batches/' + batch + '/attendance', 'GET', undefined, 404);
    await call(host, '/teacher/batch/' + batch + '/open', 'POST', undefined, 409, 'attendance');
    await call(host, '/teacher/batch/' + batch + '/schedules', 'PUT', {}, 404, 'attendance');
    await assert.rejects(query(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status)
      VALUES ($1,$2,$3,'absent')`, [eligible[0], batch, today]), { code: '23514' });
    assert.equal((await call(teacherAccount, '/teacher-batches/me', 'GET', undefined, 200, 'coordinator')).batches[0].id, batch);
    const teacherInstitutions = (await call(teacherAccount, '/teacher-partner-institutions/me', 'GET', undefined, 200, 'coordinator')).institutions;
    assert.equal(teacherInstitutions.find(({ id }) => id === partner.id).supervisor_name, 'Supervisor Test');
    assert.equal(teacherInstitutions.find(({ id }) => id === partner.id).cover_photo_url, persistedProfiles.institution.cover_photo_url);
    await query("UPDATE supervisors SET designation = 'Training Officer', department = 'Operations' WHERE user_id = $1", [host.id]);
    await query("UPDATE users SET phone = '+63 912 345 6789' WHERE id = $1", [host.id]);
    const teacherPartnerDetails = await teacherPartner(teacherAccount);
    assert.equal(teacherPartnerDetails.institution.name, tag);
    assert.equal(teacherPartnerDetails.institution.cover_photo_url, persistedProfiles.institution.cover_photo_url);
    assert.deepEqual(teacherPartnerDetails.students.map(({ student_id, batch_id }) => [student_id, batch_id]), [[eligible[0], batch]]);
    assert.deepEqual(teacherPartnerDetails.deployments.map(({ batch_id, supervisor_id, start_date, student_count }) =>
      [batch_id, supervisor_id, start_date, student_count]), [[batch, host.id, weekdays[0], 1]]);
    assert.deepEqual(teacherPartnerDetails.supervisors, [{ id: host.id, name: 'Supervisor Test', designation: 'Training Officer',
      department: 'Operations', email: host.email, phone: '+63 912 345 6789' }]);
    assert.deepEqual(await teacherPartner(secondTeacherAccount), teacherPartnerDetails);
    await teacherPartner(outsideTeacherAccount, 403);
    await teacherPartner(host, 403);
    await call(teacherAccount, '/teacher-partner-institutions/invalid', 'GET', undefined, 400, 'coordinator');
    const overviewPath = `/teacher-partner-institutions/${partner.id}/overview`;
    const teacherOverview = (actor, expected = 200) => call(actor, overviewPath, 'GET', undefined, expected, 'coordinator');
    assert.notEqual(partner.id, batch);
    const initialOverview = { student_count: 1, present_count: 0, documentation: [
      { student_id: eligible[0], total_docs: 0, graded_count: 0, pending_count: 0 },
    ] };
    assert.deepEqual(await teacherOverview(teacherAccount), initialOverview);
    assert.deepEqual(await teacherOverview(secondTeacherAccount), initialOverview);
    await teacherOverview(outsideTeacherAccount, 403);
    const attendanceApi = (actor, endpoint, expected = 200) =>
      call(actor, `/teacher/batch/${batch}/${endpoint}`, 'GET', undefined, expected, 'attendance');
    const status = await attendanceApi(secondTeacherAccount, 'status');
    assert.equal(status.scheduled_today, false);
    assert.equal(status.attendance_open, false);
    assert.equal(status.active_type, null);
    assert.ok(status.schedule.time_in.open);
    await attendanceApi(outsideTeacherAccount, 'status', 403);
    await attendanceApi(outsideTeacherAccount, 'report', 403);
    const initialReport = await attendanceApi(teacherAccount, 'report');
    assert.deepEqual(initialReport.dates, weekdays.slice(0, 10));
    assert.deepEqual(initialReport.records.map(({ student_id, date, status }) => [student_id, date, status]),
      weekdays.slice(0, 10).map((date) => [eligible[0], date, null]));
    const documentation = (actor, path, method = 'GET', body, expected = 200) =>
      call(actor, path, method, body, expected, 'documentation');
    const documentationSummary = `/partner-institutions/${partner.id}/summary`;
    const dailyDocsPath = `/daily?institutionId=${partner.id}&studentId=${eligible[0]}`;
    const initialDocRoster = (await documentation(host, documentationSummary)).students;
    assert.deepEqual(initialDocRoster.map(({ student_id, total_docs }) => [student_id, total_docs]), [[eligible[0], 0]]);
    assert.deepEqual((await documentation(secondTeacherAccount, documentationSummary)).students, initialDocRoster);
    await documentation(outsideTeacherAccount, documentationSummary, 'GET', undefined, 403);
    await documentation(outsider, documentationSummary, 'GET', undefined, 403);
    const livePath = `/location/batch/${batch}`;
    const tracking = (actor, path, method = 'GET', body, expected = 200) =>
      call(actor, path, method, body, expected, 'tracking');
    assert.deepEqual((await tracking(secondTeacherAccount, livePath)).students, []);
    await tracking(outsideTeacherAccount, livePath, 'GET', undefined, 403);
    await tracking(secondTeacherAccount, '/location/batch/invalid', 'GET', undefined, 400);
    const trackingSocket = (account) => connectSocket(base.replace(/\/api$/, ''), {
      auth: { token: generateAccessToken(account) },
      autoConnect: false, reconnection: false,
    });
    const mapViewer = trackingSocket(secondTeacherAccount);
    const otherViewer = trackingSocket(outsideTeacherAccount);
    const studentViewer = trackingSocket(student);
    const viewers = [mapViewer, otherViewer, studentViewer];
    const originalAssignment = await query(`SELECT deployment_started_on FROM teacher_batch_students
      WHERE teacher_batch_id = $1 AND student_id = $2`, [batch, eligible[0]]);
    try {
      await Promise.all(viewers.map(async (viewer) => {
        const connected = once(viewer, 'connect', { signal: AbortSignal.timeout(5000) });
        viewer.connect();
        await connected;
      }));
      const join = (viewer) => viewer.timeout(5000).emitWithAck('tracking:join_batch', batch);
      assert.deepEqual(await Promise.all(viewers.map(join)), [
        { success: true }, { success: false }, { success: false },
      ]);
      await query(`UPDATE deployment_requests SET confirmed_schedule = jsonb_set(confirmed_schedule, '{dates}', $2::jsonb)
        WHERE teacher_batch_id = $1`, [batch, JSON.stringify([today, ...initialReport.dates])]);
      await query('UPDATE teacher_batch_students SET deployment_started_on = $2 WHERE teacher_batch_id = $1', [batch, today]);
      await query('UPDATE attendance_config SET manual_open = true WHERE teacher_batch_id = $1', [batch]);
      const waitForMapChange = () => once(mapViewer, 'tracking:changed', { signal: AbortSignal.timeout(5000) });
      await query(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status)
        VALUES ($1, $2, $3, 'absent')`, [eligible[0], batch, today]);
      await tracking(student, '/attendance/check-out', 'POST', {}, 400);
      const checkInBody = { latitude: 13.36, longitude: 121.95, accuracy: 4.2 };
      const [, checkInStatuses] = await Promise.all([
        waitForMapChange(),
        Promise.all([
          tracking(student, '/attendance/check-in', 'POST', checkInBody, null),
          tracking(student, '/attendance/check-in', 'POST', checkInBody, null),
        ]),
      ]);
      assert.deepEqual(checkInStatuses.sort(), [200, 409]);
      const [[gpsEvent]] = await Promise.all([
        waitForMapChange(),
        tracking(student, '/location/update', 'POST', { latitude: 13.37, longitude: 121.96, accuracy: 3.8 }),
      ]);
      assert.deepEqual(gpsEvent, { batchId: batch });
      const { students: [liveStudent] } = await tracking(secondTeacherAccount, livePath);
      assert.equal(liveStudent.student_id, eligible[0]);
      assert.equal(liveStudent.company_name, tag);
      assert.equal(Number(liveStudent.latitude), 13.37);
      assert.equal(liveStudent.accuracy, 4);
      const history = `/location/history/${eligible[0]}`;
      assert.equal((await tracking(secondTeacherAccount, history)).length, 2);
      await tracking(secondTeacherAccount, `${history}?date=2026-02-30`, 'GET', undefined, 400);
      const liveResponse = await fetch(`${base}/tracking${livePath}`, {
        headers: { Authorization: `Bearer ${generateAccessToken(secondTeacherAccount)}` },
      });
      assert.match(liveResponse.headers.get('cache-control'), /private, no-store/);
      await liveResponse.json();
      await tracking(outsideTeacherAccount, history, 'GET', undefined, 403);
      const [, checkOutStatuses] = await Promise.all([
        waitForMapChange(),
        Promise.all([
          tracking(student, '/attendance/check-out', 'POST', {}, null),
          tracking(student, '/attendance/check-out', 'POST', {}, null),
        ]),
      ]);
      assert.deepEqual(checkOutStatuses.sort(), [200, 409]);
      assert.deepEqual((await tracking(secondTeacherAccount, livePath)).students, []);
      await tracking(student, '/location/update', 'POST', { latitude: 13.36, longitude: 121.95 }, 403);

      const { id: fileId } = await query(`INSERT INTO files (student_id, original_name, cloudinary_public_id, cloudinary_url, mime_type, resource_type)
        VALUES ($1, 'reflection.pdf', $2, 'https://example.test/raw/authenticated/reflection.pdf', 'application/pdf', 'raw') RETURNING id`,
      [eligible[0], `${tag}.pdf`]);
      const submission = { batchId: batch, date: today, fileId, reasoning: 'Practiced the assigned task.' };
      const { doc } = await documentation(student, '/daily/submit', 'POST', submission, 201);
      const { students: [reviewRoster] } = await documentation(host, documentationSummary);
      assert.equal(reviewRoster.pending_count, 1);
      const { docs: [submittedDoc] } = await documentation(host, dailyDocsPath);
      assert.equal(submittedDoc.file_id, fileId);
      assert.equal(submittedDoc.reasoning, submission.reasoning);
      assert.deepEqual((await documentation(outsider, dailyDocsPath)).docs, []);
      assert.deepEqual((await documentation(outsideTeacherAccount, dailyDocsPath)).docs, []);
      const { criteria, rubricVersion } = await documentation(host, '/criteria');
      assert.equal(criteria.length, 8);
      const criteriaRatings = criteria.map(({ id }) => ({ id, stars: 4 }));
      const gradePath = `/daily/${doc.id}/grade`;
      const gradePayload = { teacherFeedback: 'Keep documenting your progress.', criteriaRatings, rubricVersion,
        submissionVersion: submittedDoc.submission_version };
      await documentation(host, gradePath, 'POST', gradePayload, 403);
      await documentation(outsider, gradePath, 'POST', gradePayload, 403);
      await documentation(outsideTeacherAccount, gradePath, 'POST', gradePayload, 404);
      await documentation(teacherAccount, gradePath, 'POST', {
        rubricVersion,
        criteriaRatings: [...criteriaRatings.slice(1), criteriaRatings[1]],
      }, 400);
      const files = (actor, endpoint, method = 'GET', expected = 200) => call(actor, endpoint, method, undefined, expected, 'files');
      assert.ok((await files(teacherAccount, '/all')).some((file) => file.id === fileId && !file.cloudinary_url));
      assert.ok(!(await files(outsideTeacherAccount, '/all')).some((file) => file.id === fileId));
      await files(outsideTeacherAccount, `/${fileId}/download`, 'GET', 404);
      await files(student, `/${fileId}`, 'DELETE', 409);
      const storage = require('../db/cloudinary');
      const signedDownload = storage.private_download_url;
      const networkFetch = global.fetch;
      const storageUrl = 'https://example.test/evidence';
      try {
        storage.private_download_url = (publicId, format, options) => {
          assert.equal(publicId, `${tag}.pdf`);
          assert.equal(format, '');
          assert.equal(options.type, 'authenticated');
          assert.equal(options.resource_type, 'raw');
          const lifetime = options.expires_at - Math.floor(Date.now() / 1000);
          assert.ok(lifetime > 0 && lifetime <= 60);
          return storageUrl;
        };
        global.fetch = (url, options) => url === storageUrl
          ? Promise.resolve(new Response('test evidence'))
          : networkFetch(url, options);
        const download = await fetch(`${base}/files/${fileId}/download`, {
          headers: { Authorization: `Bearer ${generateAccessToken(teacherAccount)}` },
        });
        assert.equal(download.status, 200);
        assert.match(download.headers.get('cache-control'), /private, no-store/);
        assert.match(download.headers.get('content-type'), /application\/pdf/);
        assert.equal(await download.text(), 'test evidence');
      } finally {
        storage.private_download_url = signedDownload;
        global.fetch = networkFetch;
      }
      assert.equal(submittedDoc.cloudinary_url, undefined);
      await documentation(student, '/daily/submit', 'POST', { ...submission, reasoning: 'Updated reflection.' }, 201);
      const changed = await documentation(teacherAccount, gradePath, 'POST', gradePayload, 409);
      assert.equal(changed.code, 'DOCUMENTATION_CHANGED');
      const { docs: [resubmitted] } = await documentation(teacherAccount, dailyDocsPath);
      gradePayload.submissionVersion = resubmitted.submission_version;
      const { grade, doc: gradedDoc } = await documentation(teacherAccount, gradePath, 'POST', gradePayload);
      assert.equal(grade.total, 80);
      assert.equal(grade.stars, 3);
      assert.equal(grade.label, 'Very Satisfactory');
      assert.equal(gradedDoc.criteria_ratings[0].points, Number(criteria[0].points));
      assert.equal(gradedDoc.graded_by, teacherAccount.id);
      const { docs: [viewedGrade] } = await documentation(host, dailyDocsPath);
      assert.equal(viewedGrade.teacher_feedback, gradePayload.teacherFeedback);
      assert.equal(Number(viewedGrade.teacher_score), grade.total);
      assert.equal((await documentation(student, '/daily')).docs[0].teacher_feedback, gradePayload.teacherFeedback);
      await documentation(student, '/daily/submit', 'POST', submission, 409);
      const { students: [gradedRoster] } = await documentation(secondTeacherAccount, documentationSummary);
      assert.equal(gradedRoster.graded_count, 1);
      assert.equal(gradedRoster.pending_count, 0);
      const revisedCriteria = criteria.map((criterion, index) => index === 0 ? { ...criterion, points: Number(criterion.points) === 1 ? 2 : 1 } : criterion);
      const { rubricVersion: revisedVersion } = await documentation(teacherAccount, '/criteria', 'PUT', { criteria: revisedCriteria });
      assert.notEqual(revisedVersion, rubricVersion);
      await documentation(teacherAccount, gradePath, 'POST', gradePayload, 409);
      assert.equal((await documentation(student, '/daily')).docs[0].teacher_score, 80);
      await documentation(teacherAccount, gradePath, 'POST', { ...gradePayload, rubricVersion: revisedVersion }, 409);
      // Reset the fixture to an ungraded submission to exercise the revised weights.
      await query("UPDATE student_daily_documentation SET status = 'submitted' WHERE id = $1", [doc.id]);
      const { docs: [ungraded] } = await documentation(teacherAccount, dailyDocsPath);
      const changedRatings = criteriaRatings.map((rating, index) => ({ ...rating, stars: index ? 5 : 1 }));
      const { grade: weightedGrade } = await documentation(teacherAccount, gradePath, 'POST', {
        ...gradePayload, rubricVersion: revisedVersion, criteriaRatings: changedRatings, submissionVersion: ungraded.submission_version,
      });
      const points = revisedCriteria.reduce((sum, criterion) => sum + Number(criterion.points), 0);
      assert.equal(weightedGrade.total, Math.round(100 - 80 * revisedCriteria[0].points / points));
      const replacementCriteria = [...criteria.slice(0, 7), { criterion_name: 'Updated evidence', points: 5 }];
      await documentation(host, '/criteria', 'PUT', { criteria: replacementCriteria }, 403);
      const { criteria: savedCriteria } = await documentation(teacherAccount, '/criteria', 'PUT', {
        criteria: replacementCriteria, replace_all: true,
      });
      assert.deepEqual((await documentation(host, '/criteria')).criteria, savedCriteria);
      assert.ok(savedCriteria.at(-1).id > criteria.at(-1).id);
      assert.equal(savedCriteria.at(-1).criterion_name, 'Updated evidence');
    } finally {
      viewers.forEach((viewer) => viewer.disconnect());
      await query('DELETE FROM student_daily_documentation WHERE teacher_batch_id = $1 AND date = $2', [batch, today]);
      await query('DELETE FROM gps_logs WHERE teacher_batch_id = $1 AND student_id = $2', [batch, eligible[0]]);
      await query('DELETE FROM student_attendance WHERE teacher_batch_id = $1 AND date = $2', [batch, today]);
      await query('UPDATE attendance_config SET manual_open = false WHERE teacher_batch_id = $1', [batch]);
      await query('UPDATE teacher_batch_students SET deployment_started_on = $2 WHERE teacher_batch_id = $1',
        [batch, originalAssignment.deployment_started_on]);
      await query(`UPDATE deployment_requests SET confirmed_schedule = jsonb_set(confirmed_schedule, '{dates}', $2::jsonb)
        WHERE teacher_batch_id = $1`, [batch, JSON.stringify(initialReport.dates)]);
    }
    // The remaining deployment scenarios share this local HTTP server and client.
    await require('../middleware/rateLimiters').globalLimiter.resetKey('127.0.0.1');
    const { institutions: reportInstitutions } = await read(host, '/partner-institutions');
    assert.deepEqual(reportInstitutions.map(({ id }) => id), [partner.id]);
    assert.equal(reportInstitutions[0].cover_photo_url, persistedProfiles.institution.cover_photo_url);
    const institutionRoster = `/partner-institutions/${partner.id}/students`;
    assert.deepEqual((await read(host, institutionRoster)).students.map(({ student_id }) => student_id), [eligible[0]]);
    assert.deepEqual((await read(outsider, institutionRoster)).students, []);
    const teacherRoster = (actor, expected = 200) => call(actor, institutionRoster, 'GET', undefined, expected, 'coordinator');
    await query("UPDATE students SET home_address = 'Test address', preferred_partner_institution_id = $2 WHERE id = $1",
      [eligible[0], empty.id]);
    const { students: [teacherStudent] } = await teacherRoster(teacherAccount);
    assert.equal(teacherStudent.student_id, eligible[0]);
    assert.equal(teacherStudent.home_address, 'Test address');
    assert.equal(teacherStudent.preferred_partner_name, empty.name);
    assert.equal(teacherStudent.preferred_industry, 'Finance');
    assert.equal(teacherStudent.placement.batch_number, 1);
    assert.equal(teacherStudent.placement.coordinator_name, 'School Test');
    assert.equal(teacherStudent.placement.partner_institution_name, tag);
    assert.equal(teacherStudent.placement.supervisor_name, 'Supervisor Test');
    assert.deepEqual((await teacherRoster(secondTeacherAccount)).students.map(({ student_id }) => student_id), [eligible[0]]);
    await teacherRoster(outsideTeacherAccount, 403);
    const rosterSummary = `${institutionRoster}?view=roster`;
    const rosterResult = await call(teacherAccount, rosterSummary, 'GET', undefined, 200, 'coordinator');
    assert.deepEqual(rosterResult.batches.map(({ id }) => id), [batch]);
    assert.deepEqual(rosterResult.students.map(({ student_id, placement }) => [student_id, placement.batch_id]), [[eligible[0], batch]]);
    assert.equal(Object.hasOwn(rosterResult.students[0], 'home_address'), false);
    assert.equal(Object.hasOwn(rosterResult.students[0], 'guardian_name'), false);
    const profilePath = `/partner-institutions/${partner.id}/batches/${batch}/students/${eligible[0]}`;
    const { student: profile } = await call(secondTeacherAccount, profilePath, 'GET', undefined, 200, 'coordinator');
    assert.equal(profile.home_address, 'Test address');
    assert.equal(profile.placement.batch_id, batch);
    assert.equal(profile.placement.deployment_start, weekdays[0]);
    await call(outsideTeacherAccount, profilePath, 'GET', undefined, 403, 'coordinator');
    await call(teacherAccount, `/partner-institutions/${partner.id}/batches/${batch}/students/${eligible[1]}`,
      'GET', undefined, 404, 'coordinator');
    await call(teacherAccount, `${profilePath}invalid`, 'GET', undefined, 400, 'coordinator');
    await query('UPDATE students SET archived_at = now() WHERE id = $1', [eligible[0]]);
    try {
      assert.deepEqual((await call(teacherAccount, rosterSummary, 'GET', undefined, 200, 'coordinator')).students, []);
      await call(teacherAccount, profilePath, 'GET', undefined, 404, 'coordinator');
    } finally {
      await query('UPDATE students SET archived_at = NULL WHERE id = $1', [eligible[0]]);
    }
    const reportPath = '/reports-concerns';
    const teacherReportPath = '/teacher/reports-concerns';
    const concern = { partner_institution_id: partner.id, student_id: eligible[0],
      category: 'Attendance', priority: 'high', message: 'Review the attendance record.' };
    await call(outsider, reportPath, 'POST', concern, 404);
    await call(host, reportPath, 'POST', { ...concern, partner_institution_id: empty.id }, 404);
    await call(host, reportPath, 'POST', { ...concern, student_id: eligible[1] }, 404);
    const { report } = await call(host, reportPath, 'POST', concern, 201);
    assert.equal(report.partner_institution_id, partner.id);
    assert.equal(report.teacher_id, teacher.id);
    assert.equal(report.batch_id, batch);
    assert.deepEqual((await read(outsider, reportPath)).reports, []);
    assert.deepEqual((await call(outsideTeacherAccount, teacherReportPath, 'GET', undefined, 200, 'coordinator')).reports, []);
    const { reports: teacherReports } = await call(teacherAccount, teacherReportPath, 'GET', undefined, 200, 'coordinator');
    assert.equal(teacherReports[0].partner_institution_id, partner.id);
    assert.equal(teacherReports[0].partner_institution_name, tag);
    const confirmReport = `${teacherReportPath}/${report.id}/confirm`;
    await call(teacherAccount, `${teacherReportPath}/invalid/confirm`, 'PATCH', {}, 400, 'coordinator');
    await call(school, teacherReportPath, 'GET', undefined, 403, 'coordinator');
    await call(outsideTeacherAccount, confirmReport, 'PATCH', {}, 404, 'coordinator');
    const confirmed = await call(teacherAccount, confirmReport, 'PATCH', {}, 200, 'coordinator');
    const repeated = await call(teacherAccount, confirmReport, 'PATCH', {}, 200, 'coordinator');
    assert.equal(confirmed.report.status, 'resolved');
    assert.equal(repeated.report.updated_at, confirmed.report.updated_at);
    assert.ok((await read(host, reportPath)).reports.some(({ id, partner_institution_id, status }) =>
      id === report.id && partner_institution_id === partner.id && status === 'resolved'));
    await call(outsider, `${reportPath}/${report.id}`, 'DELETE', undefined, 404);
    await call(host, `${reportPath}/${report.id}`, 'DELETE');
    assert.deepEqual((await read(host, reportPath)).reports, []);
    assert.equal((await call(secondTeacherAccount, '/teacher-batches/me', 'GET', undefined, 200, 'coordinator')).batches[0].id, batch);
    assert.equal((await call(secondTeacherAccount, '/teacher-batches/' + batch + '/students', 'GET', undefined, 200, 'coordinator')).students[0].student_id, eligible[0]);
    await call(outsideTeacherAccount, '/teacher-batches/' + batch + '/students', 'GET', undefined, 403, 'coordinator');
    const placement = (await call(student, '/placement/me')).placement;
    assert.ok(placement.approval_date);
    assert.equal(placement.cover_photo_url, persistedProfiles.institution.cover_photo_url);
    assert.deepEqual(placement.attendance_dates, weekdays.slice(0, 10));
    assert.equal(placement.instructions, 'Report to reception');
    assert.equal(placement.teachers.length, 2);
    const unrelatedPlacement = await call(studentsById.get(eligible[1]), '/placement/me');
    assert.equal(unrelatedPlacement.placement, null);
    assert.equal(unrelatedPlacement.assignment?.cover_photo_url ?? null, null);
    assert.deepEqual((await getStudentSchedules(eligible[0]))[0].attendance_dates.split(','), weekdays.slice(0, 10));
    const alternatePartner = await query("INSERT INTO partner_institutions (name,address) VALUES ($1,'Main office') RETURNING id", [`${tag} Alternate`]);
    const nextPartner = await query("INSERT INTO partner_institutions (name,address) VALUES ($1,'Main office') RETURNING id", [`${tag} Next`]);
    const nextHost = await user('supervisor', 'next-host', period.id);
    await query("INSERT INTO supervisors (user_id,first_name,last_name,company_name) VALUES ($1,'Supervisor','Next',$2)",
      [nextHost.id, nextHost.email]);
    await registerSupervisor(alternatePartner, outsider);
    await registerSupervisor(nextPartner, nextHost);
    const counterBoth = await create({ partner_id: alternatePartner.id, student_ids: [] });
    const revisionOptions = await read(outsider, counterBoth + '/review-options');
    assert.ok(revisionOptions.teachers.some(({ id }) => id === secondTeacher.id));
    assert.ok(revisionOptions.strands.includes('STEM'));
    await call(host, counterBoth + '/review-options', 'GET', undefined, 404);
    const changes = { status: 'changes_requested', start: weekdays[1], capacity: 1,
      teacher_ids: [secondTeacher.id], strands: null, reason: 'Please use the revised date and teacher.' };
    await amend(host, counterBoth, 'review', { ...changes, revision: 0 }, 404);
    await amend(outsider, counterBoth, 'review', { ...changes, revision: 0 });
    const returned = (await read(school, counterBoth)).request;
    assert.equal(returned.status, 'changes_requested');
    assert.equal(returned.counterproposal.reason, changes.reason);
    assert.deepEqual(returned.counterproposal.teacher_ids, [secondTeacher.id]);
    assert.equal(returned.counterproposal.teacher_name, 'Teacher Two');
    assert.equal(returned.counterproposal.strands, null);
    assert.equal(returned.proposal.start, weekdays[0]);
    const returnedCards = await stagePartners('requesting', 'changes_requested');
    const returnedCard = returnedCards.find(({ id }) => id === alternatePartner.id);
    assert.equal(returnedCard.requested_changes.reason, changes.reason);
    assert.equal(returnedCard.proposal.capacity, 2);
    const revised = { ...proposal, start: weekdays[1], capacity: 1, teacher_ids: [secondTeacher.id], strands: null, student_ids: [] };
    await amend(school, counterBoth, 'resubmit', { ...revised, revision: 0 }, 409);
    await amend(school, counterBoth, 'resubmit', { ...revised, revision: 1 });
    const supervisorInbox = await read(outsider, prefix);
    const revisionCard = supervisorInbox.requests.find(({ id }) => id === returned.id);
    assert.equal(revisionCard.status, 'pending');
    assert.equal(revisionCard.coordinator_school, 'Test High School');
    assert.equal(revisionCard.previous_proposal.capacity, 2);
    assert.match(revisionCard.previous_proposal.teacher_name, /Teacher Test/);
    assert.equal(revisionCard.original_proposal.start, weekdays[0]);
    assert.equal(revisionCard.proposal.start, weekdays[1]);
    assert.equal(revisionCard.coordinator_department, 'Senior High School');
    const commentOnly = { ...changes, revision: 2, reason: 'Add instructions about safety equipment.' };
    await amend(outsider, counterBoth, 'review', { ...commentOnly, reason: '' }, 400);
    await amend(outsider, counterBoth, 'review', commentOnly);
    await amend(school, counterBoth, 'resubmit', { ...revised, revision: 3, notes: 'Bring safety equipment.' });
    await amend(outsider, counterBoth, 'review', { revision: 4, status: 'approved' });
    const approvedRevision = await read(school, counterBoth);
    assert.equal(approvedRevision.request.id, returned.id);
    assert.equal(approvedRevision.request.status, 'approved');
    assert.equal(approvedRevision.request.previous_proposal.notes, proposal.notes);
    assert.equal(approvedRevision.request.proposal.notes, 'Bring safety equipment.');
    assert.deepEqual(approvedRevision.history.filter(({ action }) => action === 'revision_requested').map(({ reason, actor_id }) => [reason, actor_id]),
      [[commentOnly.reason, outsider.id], [changes.reason, outsider.id]]);
    assert.equal(approvedRevision.history.filter(({ action, actor_id }) => action === 'resubmitted' && actor_id === school.id).length, 2);
    const supervisorRevisionHistory = (await read(outsider, counterBoth)).history;
    assert.deepEqual(supervisorRevisionHistory.filter(({ action }) => action === 'revision_requested').map(({ reason }) => reason),
      [commentOnly.reason, changes.reason]);
    assert.equal(supervisorRevisionHistory.filter(({ action }) => action === 'resubmitted').length, 2);
    assert.equal((await read(host, prefix + '/options')).standard_schedule.required_hours, 80);
    await amend(school, counterBoth, 'finalize', { revision: 5, student_ids: [eligible[0]] }, 409);
    const next = await create({ partner_id: nextPartner.id, student_ids: [eligible[1]], capacity: 2 });
    const supervisorProposal = await read(nextHost, next);
    assert.deepEqual(supervisorProposal.proposed_students, []);
    assert.equal(Object.hasOwn(supervisorProposal.request.proposal, 'student_ids'), false);
    assert.equal(Object.hasOwn(supervisorProposal.request.original_proposal, 'student_ids'), false);
    assert.ok(supervisorProposal.history.every((event) => !Object.hasOwn(event, 'before_state') &&
      !Object.hasOwn(event.after_state || {}, 'student_ids')));
    const privateProposal = await fetch(base + '/supervisor' + next, {
      headers: { Authorization: `Bearer ${generateAccessToken(nextHost)}` },
    });
    assert.equal(privateProposal.status, 200);
    assert.match(privateProposal.headers.get('cache-control'), /no-store/);
    await privateProposal.json();
    await amend(nextHost, next, 'review', { revision: 0, status: 'approved' });
    const outcomes = await Promise.all([
      amend(school, next, 'finalize', { revision: 1, student_ids: [eligible[1]] }, null),
      amend(school, counterBoth, 'finalize', { revision: 5, student_ids: [eligible[1]] }, null),
    ]);
    assert.deepEqual(outcomes.toSorted(), [200, 409]);
    const owner = outcomes[0] === 200 ? next : counterBoth;
    const other = outcomes[0] === 200 ? counterBoth : next;
    const reviewer = outcomes[0] === 200 ? nextHost : outsider;
    const ownerRequest = (await read(school, owner)).request;
    const otherRequest = (await read(school, other)).request;
    await assert.rejects(query(`INSERT INTO partner_student_assignments (deployment_request_id, student_id, status)
      VALUES ($1,$2,'pending')`, [otherRequest.id, eligible[1]]), { code: '23505' });
    const studentRejection = { student_id: eligible[1], status: 'rejected', reason: 'Shift unavailable' };
    assert.equal((await read(school, other + '/assignment-candidates')).students.some(({ id }) => id === eligible[1]), false);
    const pendingList = await read(reviewer, prefix + '/student-approvals');
    assert.ok(pendingList.assignments.some(({ student_id, status, eligible: canAccept }) =>
      student_id === eligible[1] && status === 'pending' && canAccept));
    await amend(reviewer, owner, 'review-students', { revision: ownerRequest.revision,
      decisions: [{ ...studentRejection, reason: '' }] }, 400);
    await amend(reviewer, owner, 'review-students', { revision: ownerRequest.revision, decisions: [studentRejection] });
    assert.ok((await read(reviewer, prefix + '/student-approvals')).assignments.every(({ status }) => status === 'pending'));
    const returnedStudents = await read(school, prefix + '/student-approvals');
    assert.ok(returnedStudents.assignments.some(({ student_id, status, rejection_reason }) =>
      student_id === eligible[1] && status === 'rejected' && rejection_reason === studentRejection.reason));
    assert.equal((await read(school, other + '/assignment-candidates')).students.some(({ id }) => id === eligible[1]), false);
    await amend(school, owner, 'submit-students', { revision: ownerRequest.revision + 1, student_ids: [], release_ids: [eligible[1]] });
    assert.ok((await read(school, other + '/assignment-candidates')).students.some(({ id }) => id === eligible[1]));
    const nextRevision = (await read(school, next)).request.revision;
    await amend(school, next, 'submit-students', { revision: nextRevision, student_ids: [eligible[1], eligible[3]] });
    await amend(nextHost, next, 'review-students', { revision: nextRevision + 1, decisions: [
      { student_id: eligible[1], status: 'accepted' }, { student_id: eligible[3], status: 'rejected', reason: 'Adjust shift' },
    ] });
    const mixedReview = await read(school, next);
    assert.deepEqual(mixedReview.roster, []);
    const stillAvailable = (await stagePartners('approved')).find(({ id }) => id === nextPartner.id);
    assert.equal(stillAvailable.assigned_students, 1);
    assert.equal((await read(school, counterBoth + '/assignment-candidates')).students.some(({ id }) => id === eligible[1]), false);
    assert.equal((await call(studentsById.get(eligible[3]), '/placement/me')).placement, null);
    await amend(school, next, 'submit-students', { revision: nextRevision + 2, student_ids: [eligible[3]] });
    const awaitingApproval = await read(school, prefix + '/student-approvals');
    const summary = awaitingApproval.deployment_summaries[mixedReview.request.id];
    assert.equal(summary.id, nextPartner.id);
    assert.equal(summary.address, 'Main office');
    assert.equal(summary.request_count, 1);
    assert.equal(summary.assigned_students, 1);
    assert.equal(summary.is_active, true);
    assert.equal(summary.schedule_status, 'upcoming');
    assert.deepEqual(summary.confirmed_schedule, mixedReview.request.confirmed_schedule);
    await amend(nextHost, next, 'review-students', { revision: nextRevision + 3, decisions: [{ student_id: eligible[3], status: 'accepted' }] });
    assert.equal((await read(school, prefix + '/student-approvals')).deployment_summaries[mixedReview.request.id], undefined);
    const reviewed = await read(school, next);
    assert.ok(reviewed.history.some(({ after_state }) => after_state?.decisions?.some(({ reason }) => reason === 'Adjust shift')));
    assert.equal(reviewed.roster.length, 0);

    const approved = await query(`UPDATE student_requirement_submissions SET status = 'Approved', progress = 100
      WHERE student_id = $1 RETURNING id`, [eligible[2]]);
    await query(`INSERT INTO student_requirement_statuses (submission_id,document_type_id,status)
      SELECT $1,id,'APPROVED' FROM document_types WHERE COALESCE(is_active,true)`, [approved.id]);
    const alternate = (await read(school, counterBoth)).request;
    await amend(school, counterBoth, 'submit-students', { revision: alternate.revision, student_ids: [eligible[2]] });
    await amend(outsider, counterBoth, 'review-students', { revision: alternate.revision + 1,
      decisions: [{ student_id: eligible[2], status: 'accepted' }] });
    const secondSelection = { request_ids: [reviewed.request.id, alternate.id], creation_key: randomUUID() };
    await query('UPDATE partner_institutions SET is_active = false WHERE id = $1', [nextPartner.id]);
    deploymentMail.length = 0;
    await call(school, prefix + '/batches', 'POST', secondSelection, 400);
    assert.equal(deploymentMail.length, 0);
    assert.equal((await read(school, counterBoth)).request.teacher_batch_id, null);
    await query('UPDATE partner_institutions SET is_active = true WHERE id = $1', [nextPartner.id]);
    const { batch: secondBatch } = await call(school, prefix + '/batches', 'POST', secondSelection);
    assert.equal(secondBatch.name, 'BATCH - 2');
    assert.deepEqual(deploymentMail.map(({ to }) => to).sort(),
      [eligible[1], eligible[2], eligible[3]].map((id) => studentsById.get(id).email).sort());
    const { batches: hostDeployments } = await call(host, '/batches?include_students=false');
    const { batches: nextHostDeployments } = await call(nextHost, '/batches?include_students=false');
    assert.ok(hostDeployments.some(({ coordinator_batch_id, batch_number }) =>
      coordinator_batch_id === firstBatch.id && batch_number === 1));
    assert.ok(nextHostDeployments.some(({ coordinator_batch_id, batch_number, partner_request_id }) =>
      coordinator_batch_id === secondBatch.id && batch_number === 2 && partner_request_id === reviewed.request.id));
    assert.ok(hostDeployments.every(({ coordinator_batch_id }) => coordinator_batch_id !== secondBatch.id));
    // Migration 047 grouped earlier deployments without a batch creation key.
    const backfilledBatch = await query(`INSERT INTO coordinator_deployment_batches (coordinator_id, batch_number)
      VALUES ($1, 3) RETURNING id`, [school.id]);
    await query('UPDATE deployment_requests SET coordinator_batch_id = $2 WHERE id = $1',
      [previousRequest.id, backfilledBatch.id]);
    const monitored = (await read(school, prefix + '/batches')).batches;
    assert.deepEqual(monitored.map(({ name }) => name), ['BATCH - 2', 'BATCH - 1']);
    assert.deepEqual(monitored[0].deployments.map(({ request_id, student_count }) => [request_id, student_count]),
      [[alternate.id, 1], [reviewed.request.id, 2]]);
    const rosterUrl = (id) => `${prefix}/batches/${id}/roster`;
    const { students_by_request: liveRoster } = await read(school, rosterUrl(secondBatch.id));
    assert.deepEqual(liveRoster[alternate.id].map(({ student_id }) => student_id), [eligible[2]]);
    assert.deepEqual(liveRoster[reviewed.request.id].map(({ student_id }) => student_id), [eligible[1], eligible[3]]);
    assert.ok(monitored[0].deployments.every(({ ended_student_count }) => ended_student_count === 0));
    await call(outsideSchool, rosterUrl(secondBatch.id), 'GET', undefined, 404);
    await call(school, rosterUrl(backfilledBatch.id), 'GET', undefined, 404);
    assert.equal((await read(school, next)).roster.length, 2);

    // A teacher can have access to one deployment at a partner without having access to its other roster.
    await query('UPDATE deployment_requests SET partner_institution_id = $2 WHERE id = $1', [alternate.id, partner.id]);
    try {
      assert.deepEqual((await teacherRoster(teacherAccount)).students.map(({ student_id }) => student_id), [eligible[0]]);
      const { students: sharedRoster } = await teacherRoster(secondTeacherAccount);
      assert.deepEqual(sharedRoster.map(({ student_id }) => student_id).sort(), [eligible[0], eligible[2]].sort());
      const leadPartnerDetails = await teacherPartner(teacherAccount);
      assert.deepEqual(leadPartnerDetails.supervisors.map(({ id }) => id), [host.id]);
      assert.deepEqual(leadPartnerDetails.deployments.map(({ batch_id }) => batch_id), [batch]);
      assert.deepEqual(leadPartnerDetails.students.map(({ student_id }) => student_id), [eligible[0]]);
      const sharedPartnerDetails = await teacherPartner(secondTeacherAccount);
      assert.deepEqual(new Set(sharedPartnerDetails.students.map(({ student_id }) => student_id)), new Set([eligible[0], eligible[2]]));
      assert.deepEqual(new Set(sharedPartnerDetails.supervisors.map(({ id }) => id)), new Set([host.id, outsider.id]));
      assert.deepEqual(new Set(sharedPartnerDetails.deployments.map(({ supervisor_id }) => supervisor_id)), new Set([host.id, outsider.id]));
      const otherBatch = sharedPartnerDetails.deployments.find(({ supervisor_id }) => supervisor_id === outsider.id).batch_id;
      const filteredRoster = await call(secondTeacherAccount, `${institutionRoster}?view=roster&placementIds=${otherBatch}`,
        'GET', undefined, 200, 'coordinator');
      assert.deepEqual(filteredRoster.students.map(({ student_id }) => student_id), [eligible[2]]);
      await call(teacherAccount, `${overviewPath}?placementIds=${otherBatch}`, 'GET', undefined, 403, 'coordinator');
      const filteredOverview = await call(secondTeacherAccount, `${overviewPath}?placementIds=${otherBatch}`,
        'GET', undefined, 200, 'coordinator');
      assert.equal(filteredOverview.student_count, 1);
      const filteredPartner = await call(secondTeacherAccount, `${teacherPartnerPath}?placementIds=${otherBatch}`,
        'GET', undefined, 200, 'coordinator');
      assert.deepEqual(filteredPartner.deployments.map(({ batch_id }) => batch_id), [otherBatch]);
      const filteredGrades = await call(secondTeacherAccount, `/teacher/my-batch?placementIds=${otherBatch}`,
        'GET', undefined, 200, 'evaluation');
      assert.deepEqual(filteredGrades.groups.map(({ batch_id }) => batch_id), [otherBatch]);
      assert.deepEqual((await documentation(secondTeacherAccount, `${documentationSummary}?batchId=${otherBatch}`)).students
        .map(({ student_id }) => student_id), [eligible[2]]);
      await documentation(teacherAccount, `${documentationSummary}?batchId=${otherBatch}`, 'GET', undefined, 403);
      assert.deepEqual((await documentation(host, documentationSummary)).students.map(({ student_id }) => student_id), [eligible[0]]);
      assert.deepEqual((await documentation(secondTeacherAccount, documentationSummary)).students
        .map(({ student_id }) => student_id).sort(), [eligible[0], eligible[2]].sort());
    } finally {
      await query('UPDATE deployment_requests SET partner_institution_id = $2 WHERE id = $1', [alternate.id, alternatePartner.id]);
    }

    const windows = { time_in_open: '08:15', time_in_close: '08:45', time_out_open: '17:15', time_out_close: '17:45' };
    await call(host, `/batches/${batch}/attendance-windows`, 'PUT', windows);
    assert.deepEqual((await teacherPartner(teacherAccount)).deployments[0].attendance_windows, windows);
    await amend(host, draft, 'amendment', { revision: 10, start: weekdays[1], reason: 'Additional training day' });
    await amend(host, draft, 'amendment-decision', { revision: 11, decision: 'accept' }, 409);
    assert.deepEqual((await call(host, '/batches/' + batch + '/attendance')).dates, weekdays.slice(0, 10));
    await amend(school, draft, 'amendment-decision', { revision: 11, decision: 'accept' });
    const [amendedSchedule] = (await teacherPartner(teacherAccount)).deployments;
    assert.deepEqual(amendedSchedule.attendance_windows, windows);
    assert.deepEqual(amendedSchedule.regular_workdays, weekdays.slice(1, 11));
    assert.equal(amendedSchedule.amendments.length, 1);
    assert.deepEqual(amendedSchedule.amendments[0].previous_workdays, weekdays.slice(0, 10));
    assert.deepEqual(amendedSchedule.amendments[0].workdays, weekdays.slice(1, 11));
    assert.deepEqual((await read(school, draft)).request.confirmed_schedule.windows, windows);
    assert.deepEqual((await call(host, '/batches/' + batch + '/attendance')).dates, weekdays.slice(1, 11));
    assert.deepEqual((await call(student, '/student/schedule', 'GET', undefined, 200, 'attendance')).schedules[0].attendance_dates.split(','), weekdays.slice(1, 11));
    await amend(school, draft, 'amendment', { revision: 12, start: weekdays[2], reason: 'School calendar update' });
    await amend(host, draft, 'amendment-decision', { revision: 13, decision: 'reject', reason: 'Site closed' });
    assert.deepEqual((await call(host, '/batches/' + batch + '/attendance')).dates, weekdays.slice(1, 11));
    await query(`INSERT INTO student_daily_documentation (student_id, teacher_batch_id, date, day_number, reasoning, status)
      VALUES ($1,$2,$3,1,'Preserved evidence','submitted')`, [eligible[0], batch, weekdays[0]]);
    const attendance = await query(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status)
      VALUES ($1,$2,$3,'present') RETURNING id`, [eligible[0], batch, weekdays[1]]);
    const currentReport = await attendanceApi(secondTeacherAccount, 'report');
    assert.deepEqual(currentReport.dates, weekdays.slice(1, 11));
    assert.equal(currentReport.records[0].attendance_id, attendance.id);
    assert.equal(currentReport.records[0].status, 'present');
    const assignment = await query(`SELECT deployment_started_on FROM teacher_batch_students
      WHERE teacher_batch_id = $1 AND student_id = $2`, [batch, eligible[0]]);
    await query(`UPDATE teacher_batch_students SET deployment_started_on = $3, deployment_ended_on = $4
      WHERE teacher_batch_id = $1 AND student_id = $2`, [batch, eligible[0], weekdays[2], weekdays[5]]);
    try {
      const partialReport = await attendanceApi(teacherAccount, 'report');
      assert.deepEqual(partialReport.dates, currentReport.dates);
      assert.deepEqual(partialReport.records.map(({ date }) => date), weekdays.slice(2, 5));
    } finally {
      await query(`UPDATE teacher_batch_students SET deployment_started_on = $3, deployment_ended_on = NULL
        WHERE teacher_batch_id = $1 AND student_id = $2`, [batch, eligible[0], assignment.deployment_started_on]);
    }
    // Simulate a published deployment that was grouped by the backfill.
    await query('UPDATE coordinator_deployment_batches SET creation_key = NULL WHERE id = $1', [firstBatch.id]);
    const availableToRebatch = (await stagePartners('completed')).find(({ id }) => id === partner.id);
    assert.equal(availableToRebatch.schedule_published, true);
    const rebatchSelection = { request_ids: [result.request.id], creation_key: randomUUID() };
    deploymentMail.length = 0;
    const { batch: replacementBatch } = await call(school, prefix + '/batches', 'POST', rebatchSelection);
    const regrouped = (await read(school, draft)).request;
    assert.equal(regrouped.coordinator_batch_id, replacementBatch.id);
    assert.equal(regrouped.teacher_batch_id, batch);
    assert.equal((await teacherRoster(teacherAccount)).students[0].placement.batch_number, 4);
    assert.equal(includesPartner(await stagePartners('completed')), false);
    assert.deepEqual((await call(school, prefix + '/batches', 'POST', rebatchSelection)).batch, replacementBatch);
    assert.deepEqual(deploymentMail.map(({ to }) => to), [student.email]);
    assert.match(deploymentMail[0].text, /next scheduled immersion day/);
    assert.ok(await query('SELECT 1 FROM student_attendance WHERE id = $1 AND teacher_batch_id = $2', [attendance.id, batch]));
    assert.deepEqual((await getStudentSchedules(eligible[0]))[0].attendance_dates.split(','), weekdays.slice(1, 11));
    assert.equal((await call(student, '/journey')).stages.immersion, 'active');
    const evaluationApi = (actor, path, method = 'GET', body, expected = 200) =>
      call(actor, path, method, body, expected, 'evaluation');
    const evaluationRoster = (await evaluationApi(host, '/my-students')).students;
    const evaluationStudent = evaluationRoster.find(({ student_id }) => student_id === eligible[0]);
    assert.equal(evaluationStudent.partner_institution_id, partner.id);
    assert.equal(evaluationStudent.partner_institution_name, tag);
    assert.equal(evaluationStudent.batch_id, batch);
    assert.equal(evaluationStudent.attendance_days, 0);
    assert.equal(evaluationStudent.required_attendance_days, 10);
    assert.equal((await evaluationApi(outsider, '/my-students')).students.some(({ student_id }) => student_id === eligible[0]), false);
    const originalCriteria = await evaluationApi(host, '/criteria');
    const criteriaDraft = [
      { ...originalCriteria.criteria[0], category_name: 'Cooperation', indicators: ['Works with others', 'Shares updates'] },
      { id: 'new-category', category_name: 'Work quality', indicators: ['Checks completed work'] },
    ];
    const savedCriteria = await evaluationApi(host, '/criteria', 'PUT', {
      criteria: criteriaDraft, criteriaVersion: originalCriteria.criteria_version,
    });
    const [cooperation, workQuality] = savedCriteria.criteria;
    assert.deepEqual(savedCriteria.criteria.map(({ category_name }) => category_name), ['Cooperation', 'Work quality']);
    assert.ok(Number.isInteger(workQuality.id) && workQuality.id !== cooperation.id);
    assert.deepEqual(await evaluationApi(host, '/criteria'), {
      criteria: savedCriteria.criteria, criteria_version: savedCriteria.criteria_version,
    });
    await evaluationApi(host, '/criteria', 'PUT', { criteria: criteriaDraft, criteriaVersion: originalCriteria.criteria_version }, 409);
    const scores = {
      [cooperation.id]: { indicators: [5, 4] },
      [workQuality.id]: { indicators: [3] },
    };
    const evaluationPayload = { batchId: batch, studentId: eligible[0], partnerInstitutionId: partner.id,
      criteriaVersion: savedCriteria.criteria_version, categoryScores: scores, comments: 'Shows steady progress.' };
    await evaluationApi(host, '/submit', 'POST', evaluationPayload, 400);
    await evaluationApi(outsider, '/submit', 'POST', evaluationPayload, 403);
    await evaluationApi(host, '/submit', 'POST', { ...evaluationPayload, partnerInstitutionId: empty.id }, 403);
    await query(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status, check_in_time, check_out_time)
      SELECT $1, $2, day, 'checked_out', day + time '08:00', day + time '17:00' FROM unnest($3::date[]) day
      ON CONFLICT (student_id, date) DO UPDATE SET status = EXCLUDED.status,
        check_in_time = EXCLUDED.check_in_time, check_out_time = EXCLUDED.check_out_time`,
    [eligible[0], batch, weekdays.slice(1, 11)]);
    assert.equal((await evaluationApi(host, '/my-students')).students.find(({ student_id }) => student_id === eligible[0]).attendance_days, 0);
    await evaluationApi(host, '/submit', 'POST', evaluationPayload, 400);
    const historicalDays = Array.from({ length: 10 }, (_, index) => dateAfter(today, index - 9));
    const previousStart = await query('SELECT deployment_started_on FROM teacher_batch_students WHERE teacher_batch_id = $1 AND student_id = $2',
      [batch, eligible[0]]);
    const setEvaluationSchedule = async (dates, startsOn) => {
      await query("UPDATE deployment_requests SET confirmed_schedule = jsonb_set(confirmed_schedule, '{dates}', $2::jsonb) WHERE id = $1",
        [regrouped.id, JSON.stringify(dates)]);
      await query('UPDATE teacher_batch_students SET deployment_started_on = $3 WHERE teacher_batch_id = $1 AND student_id = $2',
        [batch, eligible[0], startsOn]);
    };
    await setEvaluationSchedule(historicalDays, historicalDays[0]);
    await query(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status, check_in_time, check_out_time)
      SELECT $1, $2, day, 'checked_out', day + time '08:00', day + time '17:00' FROM unnest($3::date[]) day`,
    [eligible[0], batch, historicalDays]);
    const monitor = prefix + '/monitoring';
    const monitoringDetail = `${monitor}/${batch}/students/${eligible[0]}`;
    const monitoringRoster = await call(school, `${monitor}?batchId=${batch}&search=student%200`);
    assert.equal(monitoringRoster.total, 1);
    assert.ok(monitoringRoster.deployments.some(({ batch_id }) => batch_id === batch));
    const [monitoredStudent] = monitoringRoster.students;
    assert.equal(monitoredStudent.student_id, eligible[0]);
    assert.equal(monitoredStudent.partner_name, tag);
    assert.equal(monitoredStudent.user_id, undefined);
    assert.equal(monitoredStudent.attendance.completed, 10);
    assert.equal(monitoredStudent.days, undefined);
    assert.equal((await call(school, `${monitor}?batchId=${batch}&search=student%200&page=2`)).students.length, 0);
    const forPartner = await call(school, `${monitor}?partnerId=${nextPartner.id}`);
    assert.deepEqual(new Set(forPartner.students.map(({ student_id }) => student_id)), new Set([eligible[1], eligible[3]]));
    assert.ok(forPartner.students.every(({ partner_id }) => partner_id === nextPartner.id));
    assert.equal((await call(school, `${monitor}?partnerId=${nextPartner.id}&batchId=${batch}`)).total, 0);
    await call(school, `${monitor}?partnerId=invalid`, 'GET', undefined, 400);

    async function readSpreadsheet(actor, path, filename, params, format) {
      const exportQuery = new URLSearchParams({ ...params, format });
      const response = await fetch(`${base}${path}?${exportQuery}`, {
        headers: { Authorization: `Bearer ${generateAccessToken(actor)}` },
      });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), format === 'xlsx' ? /spreadsheetml\.sheet/ : /^text\/csv/);
      assert.match(response.headers.get('content-disposition'), new RegExp(`${filename}-.*\\.${format}`));
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const workbook = xlsx.read(Buffer.from(await response.arrayBuffer()));
      return xlsx.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
    }
    const progressExport = (actor, params, format) =>
      readSpreadsheet(actor, `/coordinator${monitor}/export`, 'deployed-student-progress', params, format);
    const [studentExport, ...otherStudents] = await progressExport(school, {
      partnerId: partner.id, batchId: batch, search: 'student 0', page: 2,
    }, 'xlsx');
    assert.deepEqual(otherStudents, []);
    assert.equal(studentExport.Student, monitoredStudent.student_name);
    assert.equal(studentExport['Partner Institution'], tag);
    assert.equal(studentExport['Hours Credited'], monitoredStudent.hours.credited);
    assert.equal(studentExport['Placement Status'], monitoredStudent.placement_status);
    assert.equal(studentExport['Attendance Days Completed'], 10);
    const partnerExport = await progressExport(school, { partnerId: nextPartner.id }, 'csv');
    assert.equal(partnerExport.length, forPartner.total);
    assert.ok(partnerExport.every((row) => row['Partner Institution'] === forPartner.students[0].partner_name));
    assert.deepEqual(await progressExport(outsideSchool, { partnerId: nextPartner.id }, 'csv'), []);
    await call(host, `${monitor}/export?format=xlsx`, 'GET', undefined, 403, 'coordinator');
    await call(school, `${monitor}/export?format=pdf`, 'GET', undefined, 400);

    assert.deepEqual((await call(outsideSchool, monitor)).students, []);
    await call(outsideSchool, monitoringDetail, 'GET', undefined, 404);
    await call(host, monitor, 'GET', undefined, 403, 'coordinator');
    const { student: monitoredDetail } = await call(school, monitoringDetail);
    const { student: supervisorDetail } = await call(host, `/students/${eligible[0]}/progress?batch_id=${batch}`);
    assert.deepEqual(monitoredDetail.hours, supervisorDetail.hours);
    assert.deepEqual(monitoredDetail.days, supervisorDetail.days);
    assert.deepEqual(monitoredDetail.days.map(({ date }) => date), historicalDays);
    assert.deepEqual(monitoredDetail.documentation, supervisorDetail.documentation);
    assert.ok(monitoredDetail.requirements.checklist.length > 0);
    await require('../middleware/rateLimiters').globalLimiter.resetKey('127.0.0.1');
    const completionPath = '/completion';
    const completionList = (actor, query = '') => call(actor, completionPath + query, 'GET', undefined, 200, 'evaluation');
    const completionFor = async (actor) => (await completionList(actor))
      .students.find(({ student_id }) => student_id === eligible[0]);
    const completionExport = (actor, status, format, filters = {}) => readSpreadsheet(actor, '/evaluation/completion',
      'student-completion', { search: ' Student 0 ', status, page: 2, ...filters }, format);
    const beforeEvaluation = await completionFor(school);
    assert.equal(beforeEvaluation.requirements.complete, true);
    assert.equal(beforeEvaluation.hoursComplete, true);
    assert.deepEqual(beforeEvaluation.documentation, monitoredDetail.documentation);
    assert.equal(beforeEvaluation.evaluated, false);
    assert.equal(beforeEvaluation.complete, false);
    assert.equal(beforeEvaluation.partner_id, partner.id);
    assert.equal(beforeEvaluation.batch_name, replacementBatch.name);
    assert.equal(beforeEvaluation.coordinator_batch_id, replacementBatch.id);
    const groupedRoster = await completionList(school, `?coordinatorBatchId=${secondBatch.id}`);
    assert.deepEqual(new Set(groupedRoster.students.map(({ student_id }) => student_id)), new Set(eligible.slice(1)));
    const partnerRoster = await completionList(school, `?coordinatorBatchId=${secondBatch.id}&partnerId=${nextPartner.id}`);
    assert.deepEqual(new Set(partnerRoster.students.map(({ student_id }) => student_id)), new Set([eligible[1], eligible[3]]));
    assert.equal((await completionList(school, `?batchId=${batch}&partnerId=${partner.id}`)).students[0].student_id, eligible[0]);
    assert.deepEqual((await completionList(school, `?coordinatorBatchId=${secondBatch.id}&partnerId=${partner.id}`)).students, []);
    const secondPlacement = (await read(school, next)).request.teacher_batch_id;
    await query(`INSERT INTO teacher_batch_students (teacher_batch_id, student_id, deployment_started_on, assigned_at)
      VALUES ($1, $2, $3, now() + interval '1 minute')`, [secondPlacement, eligible[0], today]);
    try {
      assert.equal((await completionFor(school)).batch_id, secondPlacement);
      const earlierPlacement = await completionList(school, `?coordinatorBatchId=${replacementBatch.id}`);
      assert.equal(earlierPlacement.students.find(({ student_id }) => student_id === eligible[0])?.batch_id, batch);
    } finally {
      await query('DELETE FROM teacher_batch_students WHERE teacher_batch_id = $1 AND student_id = $2',
        [secondPlacement, eligible[0]]);
    }
    const csvFilters = { partnerId: partner.id, coordinatorBatchId: replacementBatch.id };
    const [incompleteExport, ...extraIncomplete] = await completionExport(school, 'incomplete', 'csv', csvFilters);
    assert.deepEqual(extraIncomplete, []);
    assert.equal(incompleteExport.Student, beforeEvaluation.student_name);
    assert.equal(incompleteExport.Batch, replacementBatch.name);
    assert.equal(incompleteExport['Partner Institution'], tag);
    assert.equal(incompleteExport['Documentation Reviewed'], beforeEvaluation.documentation.completed);
    assert.equal(incompleteExport['Documentation Expected'], beforeEvaluation.documentation.total);
    assert.equal(incompleteExport['Supervisor Evaluation'], 'Pending');
    assert.equal(incompleteExport['Overall Status'], 'Incomplete');
    assert.deepEqual(await completionExport(school, 'complete', 'xlsx'), []);
    assert.deepEqual(await completionExport(school, 'incomplete', 'csv', { ...csvFilters, partnerId: nextPartner.id }), []);
    for (const actor of [outsideSchool, outsideTeacherAccount, outsider]) {
      assert.equal(await completionFor(actor), undefined);
    }
    await call(student, completionPath, 'GET', undefined, 403, 'evaluation');
    await call(student, `${completionPath}?format=csv`, 'GET', undefined, 403, 'evaluation');
    await call(school, `${completionPath}?format=xlsx&status=unknown`, 'GET', undefined, 400, 'evaluation');
    await call(school, `${completionPath}?format=pdf`, 'GET', undefined, 400, 'evaluation');
    await call(school, `${completionPath}?format=csv&partnerId=invalid`, 'GET', undefined, 400, 'evaluation');
    await call(school, `${completionPath}?coordinatorBatchId=0`, 'GET', undefined, 400, 'evaluation');

    assert.equal((await evaluationApi(host, '/my-students')).students.find(({ student_id }) => student_id === eligible[0]).attendance_days, 10);
    await evaluationApi(host, '/submit', 'POST', { ...evaluationPayload, criteriaVersion: undefined }, 409);
    await evaluationApi(host, '/submit', 'POST', { ...evaluationPayload, categoryScores: {} }, 400);
    await evaluationApi(host, '/submit', 'POST', {
      ...evaluationPayload, categoryScores: { ...scores, [workQuality.id]: { indicators: [6] } },
    }, 400);
    await evaluationApi(host, '/submit', 'POST', {
      ...evaluationPayload, categoryScores: { ...scores, [cooperation.id]: { indicators: [5, 'N/A'] } },
    }, 400);
    const { evaluation: createdEvaluation } = await evaluationApi(host, '/submit', 'POST', evaluationPayload, 201);
    assert.equal(Number(createdEvaluation.overall_percentage), 80);
    assert.deepEqual(createdEvaluation.category_scores[0].ratings, [5, 4]);
    assert.deepEqual(createdEvaluation.category_scores[0].indicator_labels, cooperation.indicators);
    for (const actor of [school, host, teacherAccount, secondTeacherAccount]) {
      const completed = await completionFor(actor);
      assert.equal(completed.evaluated, true);
      assert.equal(completed.complete, true);
      assert.equal(completed.user_id, undefined);
      const [exported, ...extraComplete] = await completionExport(actor, 'complete', 'xlsx', { partnerId: partner.id, batchId: batch });
      assert.deepEqual(extraComplete, []);
      assert.equal(exported.Student, completed.student_name);
      assert.equal(exported['Hours Credited'], completed.hours.credited);
      assert.equal(exported['Requirements Status'], 'Approved');
      assert.equal(exported['Documentation Reviewed'], completed.documentation.completed);
      assert.equal(exported['Documentation Expected'], completed.documentation.total);
      assert.equal(exported['Supervisor Evaluation'], 'Evaluated');
      assert.equal(exported['Overall Status'], 'Complete');
    }
    assert.deepEqual(await completionExport(outsideSchool, 'complete', 'xlsx'), []);
    const finishedRecordsPath = '/teacher/finished-records';
    const finishedKey = `${eligible[0]}:${period.id}`;
    const finishedAction = { action: 'archive', keys: [finishedKey], year: 'test' };
    const finishedDetailsPath = `${finishedRecordsPath}/${encodeURIComponent(finishedKey)}`;
    const ownerSubmissionList = () => call(teacherAccount, '/submissions?status=Approved', 'GET', undefined, 200, 'coordinator');
    const ownerIntake = () => call(teacherAccount, '/students/pending', 'GET', undefined, 200, 'coordinator');
    await query('UPDATE students SET intake_teacher_id = $2, uploaded_by_teacher_id = $2 WHERE id = $1', [eligible[0], teacherAccount.id]);
    await query('UPDATE student_requirement_submissions SET reviewed_at = now() WHERE student_id = $1', [eligible[0]]);
    const fileType = (await getActiveDocumentTypes(pool)).find(({ input_type }) => input_type === 'file');
    const document = await query(`INSERT INTO student_documents
      (submission_id, student_id, document_type_id, original_name, file_path)
      SELECT id, student_id, $2, $3, $4 FROM student_requirement_submissions WHERE student_id = $1 RETURNING id`,
    [eligible[0], fileType.id, finishedFileName, `/uploads/requirements/${finishedFileName}`]);
    writeFileSync(finishedFilePath, 'archived requirement fixture');
    const finishedDownloadPath = `${finishedDetailsPath}/files/${document.id}`;
    // Verify the coordinator's working views against the same archive record.
    await globalLimiter.resetKey('127.0.0.1');
    await writeLimiter.resetKey('127.0.0.1');
    const coordinatorArchivePath = '/immersion-archive';
    const coordinatorStudentAction = { ...finishedAction, kind: 'student' };
    const coordinatorStudentHistory = `${coordinatorArchivePath}/students/${encodeURIComponent(finishedKey)}`;
    const coordinatorFilePath = `${coordinatorStudentHistory}/files/${document.id}`;
    const coordinatorArchive = () => call(school, coordinatorArchivePath);
    const coordinatorArchiveChange = (selection, expected = 200) => call(school, coordinatorArchivePath, 'POST', selection, expected);
    const coordinatorStudentVisible = async () => (await call(school, '/students/all')).students.some(({ id }) => id === student.id);
    assert.ok((await coordinatorArchive()).students.some(({ key }) => key === finishedKey));
    assert.ok(!(await call(outsideSchool, coordinatorArchivePath)).students.some(({ key }) => key === finishedKey));
    await call(teacherAccount, coordinatorArchivePath, 'GET', undefined, 403, 'coordinator');
    await coordinatorArchiveChange({ ...coordinatorStudentAction, keys: [finishedKey, `${eligible[1]}:${period.id}`] }, 409);
    assert.ok(await coordinatorStudentVisible());
    await coordinatorArchiveChange(coordinatorStudentAction);
    assert.equal(await coordinatorStudentVisible(), false);
    assert.ok(!(await call(school, '/submissions')).submissions.some(({ student_id }) => student_id === eligible[0]));
    await call(school, `/requirements/${eligible[0]}`, 'GET', undefined, 404);
    await call(school, monitoringDetail, 'GET', undefined, 404);
    assert.equal(await completionFor(school), undefined);
    assert.equal((await completionFor(teacherAccount)).complete, true);
    assert.equal((await completionFor(host)).complete, true);
    const coordinatorSaved = await call(school, coordinatorStudentHistory);
    assert.ok(coordinatorSaved.checklist.some(({ status }) => status === 'APPROVED'));
    assert.ok(coordinatorSaved.progress.days.length > 0);
    const coordinatorFile = await fetch(`${base}/coordinator${coordinatorFilePath}`,
      { headers: { Authorization: `Bearer ${generateAccessToken(school)}` } });
    assert.equal(coordinatorFile.status, 200);
    assert.equal(await coordinatorFile.text(), 'archived requirement fixture');
    await call(outsideSchool, coordinatorStudentHistory, 'GET', undefined, 404);
    await call(outsideSchool, coordinatorFilePath, 'GET', undefined, 404);
    await call(outsideSchool, coordinatorArchivePath, 'POST', { ...coordinatorStudentAction, action: 'restore' }, 404);
    await call(outsideSchool, coordinatorArchivePath, 'POST', coordinatorStudentAction, 409);

    const coordinatorBatchKey = `${replacementBatch.id}:${period.id}`;
    const coordinatorBatchAction = { action: 'archive', kind: 'batch', year: 'test', keys: [coordinatorBatchKey], members: [finishedKey] };
    assert.equal((await coordinatorArchive()).batches.find(({ key }) => key === coordinatorBatchKey).eligible, false);
    await coordinatorArchiveChange(coordinatorBatchAction, 409);
    const archiveScheduleFixture = await query('SELECT confirmed_schedule FROM deployment_requests WHERE id = $1', [regrouped.id]);
    const closedDays = historicalDays.map((date) => dateAfter(date, -1));
    try {
      await query('UPDATE deployment_requests SET confirmed_schedule = $2 WHERE id = $1', [regrouped.id,
        { ...archiveScheduleFixture.confirmed_schedule, start: closedDays[0], end: closedDays.at(-1), dates: closedDays }]);
      await query('UPDATE teacher_batch_students SET deployment_started_on = $3 WHERE teacher_batch_id = $1 AND student_id = $2',
        [batch, eligible[0], closedDays[0]]);
      await query(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status, check_in_time, check_out_time)
        VALUES ($1, $2, $3, 'checked_out', $3::date + time '08:00', $3::date + time '17:00')`,
      [eligible[0], batch, closedDays[0]]);
      const readyBatch = (await coordinatorArchive()).batches.find(({ key }) => key === coordinatorBatchKey);
      assert.equal(readyBatch.eligible, true, JSON.stringify(readyBatch.blockers));
      assert.deepEqual(readyBatch.affectedStudents.map(({ key }) => key), [finishedKey]);
      await coordinatorArchiveChange({ ...coordinatorBatchAction, members: [] }, 409);
      await coordinatorArchiveChange(coordinatorBatchAction);
      assert.ok(!(await call(school, prefix + '/batches')).batches.some(({ id }) => id === replacementBatch.id));
      assert.ok((await coordinatorArchive()).archivedBatches.some(({ key }) => key === coordinatorBatchKey));
      assert.ok((await coordinatorArchive()).archivedStudents.some(({ key, batchKey }) => key === finishedKey && batchKey === coordinatorBatchKey));
      await coordinatorArchiveChange({ ...coordinatorStudentAction, action: 'restore' }, 409);
      await coordinatorArchiveChange({ ...coordinatorBatchAction, action: 'restore' });
      assert.ok((await call(school, prefix + '/batches')).batches.some(({ id }) => id === replacementBatch.id));
      assert.equal(await coordinatorStudentVisible(), false);
      await coordinatorArchiveChange({ ...coordinatorStudentAction, action: 'restore' });
      assert.ok(await coordinatorStudentVisible());
      assert.equal((await call(school, `/requirements/${eligible[0]}`)).submission.reviewed_at, coordinatorSaved.reviewedAt);
      await coordinatorArchiveChange(coordinatorBatchAction);
      assert.equal(await coordinatorStudentVisible(), false);
      await coordinatorArchiveChange({ ...coordinatorBatchAction, action: 'restore' });
      assert.ok(await coordinatorStudentVisible());
    } finally {
      await query('UPDATE deployment_requests SET confirmed_schedule = $2 WHERE id = $1', [regrouped.id, archiveScheduleFixture.confirmed_schedule]);
      await query('UPDATE teacher_batch_students SET deployment_started_on = $3 WHERE teacher_batch_id = $1 AND student_id = $2',
        [batch, eligible[0], historicalDays[0]]);
      await query('DELETE FROM student_attendance WHERE student_id = $1 AND teacher_batch_id = $2 AND date = $3',
        [eligible[0], batch, closedDays[0]]);
    }
    await globalLimiter.resetKey('127.0.0.1');
    await writeLimiter.resetKey('127.0.0.1');
    const { finished } = await call(teacherAccount, finishedRecordsPath, 'GET', undefined, 200, 'coordinator');
    assert.ok(finished.some(({ key }) => key === finishedKey));
    assert.ok(!finished.some(({ key }) => key === `${eligible[1]}:${period.id}`));
    await assert.rejects(changeFinishedRecords(teacherAccount.id, { ...finishedAction,
      keys: [finishedKey, `${eligible[1]}:${period.id}`] }), { status: 409 });
    assert.ok((await ownerSubmissionList()).submissions.some(({ student_id }) => student_id === eligible[0]));
    const statusBeforeArchive = await query(`SELECT account.status, requirements.status AS requirements_status, requirements.reviewed_at
      FROM students student JOIN users account ON account.id = student.user_id
      JOIN student_requirement_submissions requirements ON requirements.student_id = student.id WHERE student.id = $1`, [eligible[0]]);
    await call(teacherAccount, finishedRecordsPath, 'POST', finishedAction, 200, 'coordinator');
    const archivedRecord = await call(teacherAccount, finishedDetailsPath, 'GET', undefined, 200, 'coordinator');
    assert.ok(archivedRecord.archivedAt);
    assert.ok(archivedRecord.reviewedAt);
    assert.ok(archivedRecord.uploadedAt);
    assert.ok(archivedRecord.checklist.every(({ status }) => status === 'APPROVED'));
    assert.ok(archivedRecord.checklist.flatMap(({ documents }) => documents).some(({ available }) => available));
    const fileResponse = await fetch(`${base}/coordinator${finishedDownloadPath}`, {
      headers: { Authorization: `Bearer ${generateAccessToken(teacherAccount)}`, Cookie: cookie },
    });
    assert.equal(fileResponse.status, 200);
    assert.equal(await fileResponse.text(), 'archived requirement fixture');
    assert.ok(!(await ownerSubmissionList()).submissions.some(({ student_id }) => student_id === eligible[0]));
    assert.ok(!(await ownerIntake()).students.some(({ id }) => id === student.id));
    await call(teacherAccount, `/requirements/${eligible[0]}`, 'GET', undefined, 404, 'coordinator');
    await call(outsideTeacherAccount, finishedDetailsPath, 'GET', undefined, 404, 'coordinator');
    await call(outsideTeacherAccount, finishedDownloadPath, 'GET', undefined, 404, 'coordinator');
    await call(outsideTeacherAccount, finishedRecordsPath, 'POST', finishedAction, 409, 'coordinator');
    await call(outsideTeacherAccount, finishedRecordsPath, 'POST', { ...finishedAction, action: 'restore' }, 409, 'coordinator');
    assert.deepEqual((await listFinishedRecords(secondTeacherAccount.id)).archived, []);
    await call(teacherAccount, finishedRecordsPath, 'POST', { ...finishedAction, action: 'restore' }, 200, 'coordinator');
    const restoredSubmission = (await ownerSubmissionList()).submissions.find(({ student_id }) => student_id === eligible[0]);
    assert.equal(restoredSubmission?.status, archivedRecord.status);
    assert.equal(restoredSubmission.reviewed_at, archivedRecord.reviewedAt);
    assert.ok((await ownerIntake()).students.some(({ id, restored_finished_record }) => id === student.id && restored_finished_record));
    await changeFinishedRecords(teacherAccount.id, finishedAction);
    const returningPeriod = await query(`INSERT INTO immersion_periods
      (period_name, academic_year, semester, start_date, end_date, is_active)
      VALUES ('Returning students', 'Next school year', 'test', $1, $2, false) RETURNING id`,
    [dateAfter(today, 100), dateAfter(today, 180)]);
    await coordinatorArchiveChange(coordinatorStudentAction);
    try {
      await query('UPDATE users SET immersion_period_id = $2 WHERE id = $1', [student.id, returningPeriod.id]);
      assert.ok(!(await ownerSubmissionList()).submissions.some(({ student_id }) => student_id === eligible[0]));
      assert.ok((await ownerIntake()).students.some(({ id }) => id === student.id));
      const newRequirements = await call(student, '/requirements/me');
      assert.equal(newRequirements.submission.status, 'Pending');
      assert.equal(newRequirements.submission.immersion_period_id, returningPeriod.id);
      assert.deepEqual(newRequirements.documents, []);
      assert.ok(await coordinatorStudentVisible());
      assert.ok((await coordinatorArchive()).archivedStudents.some(({ key }) => key === finishedKey));
      const working = await call(teacherAccount, '/submissions?status=all', 'GET', undefined, 200, 'coordinator');
      assert.equal(working.submissions.find(({ student_id }) => student_id === eligible[0]).id, newRequirements.submission.id);
      await assert.rejects(changeFinishedRecords(teacherAccount.id, { ...finishedAction,
        keys: [`${eligible[0]}:${returningPeriod.id}`] }), { status: 409 });
      assert.ok((await listFinishedRecords(teacherAccount.id)).archived.some(({ key }) => key === finishedKey));
      await changeFinishedRecords(teacherAccount.id, { ...finishedAction, action: 'restore' });
      assert.ok((await listFinishedRecords(teacherAccount.id)).finished.some(({ key }) => key === finishedKey));
      assert.equal((await call(teacherAccount, finishedDetailsPath, 'GET', undefined, 200, 'coordinator')).reviewedAt, archivedRecord.reviewedAt);
    } finally {
      await query('UPDATE users SET immersion_period_id = $2 WHERE id = $1', [student.id, period.id]);
      await coordinatorArchiveChange({ ...coordinatorStudentAction, action: 'restore' });
    }
    assert.ok((await ownerSubmissionList()).submissions.some(({ student_id }) => student_id === eligible[0]));
    assert.ok((await ownerIntake()).students.some(({ id, restored_finished_record }) => id === student.id && restored_finished_record));
    assert.deepEqual(await query(`SELECT account.status, requirements.status AS requirements_status, requirements.reviewed_at
      FROM students student JOIN users account ON account.id = student.user_id
      JOIN student_requirement_submissions requirements ON requirements.student_id = student.id
        AND requirements.immersion_period_id = account.immersion_period_id WHERE student.id = $1`, [eligible[0]]), statusBeforeArchive);
    await changeFinishedRecords(teacherAccount.id, finishedAction);
    const { status: requirementStatus } = await query('SELECT status FROM student_requirement_submissions WHERE student_id = $1 AND immersion_period_id = $2', [eligible[0], period.id]);
    await query("UPDATE student_requirement_submissions SET status = 'Hold' WHERE student_id = $1 AND immersion_period_id = $2", [eligible[0], period.id]);
    const onHold = await completionFor(school);
    assert.equal(onHold.requirements.complete, false);
    assert.equal(onHold.hoursComplete, true);
    assert.equal(onHold.evaluated, true);
    assert.equal(onHold.complete, false);
    await query('UPDATE student_requirement_submissions SET status = $2 WHERE student_id = $1 AND immersion_period_id = $3', [eligible[0], requirementStatus, period.id]);

    const lastWorkday = historicalDays.at(-1);
    await query("UPDATE student_attendance SET status = 'absent' WHERE student_id = $1 AND teacher_batch_id = $2 AND date = $3",
      [eligible[0], batch, lastWorkday]);
    const missingHours = await completionFor(school);
    assert.equal(missingHours.requirements.complete, true);
    assert.equal(missingHours.hoursComplete, false);
    assert.equal(missingHours.evaluated, true);
    assert.equal(missingHours.complete, false);
    await query("UPDATE student_attendance SET status = 'checked_out' WHERE student_id = $1 AND teacher_batch_id = $2 AND date = $3",
      [eligible[0], batch, lastWorkday]);
    const evaluationUrl = `/student/${eligible[0]}?batchId=${batch}`;
    const openedEvaluation = (await evaluationApi(host, evaluationUrl)).evaluation;
    assert.equal(openedEvaluation.comments, 'Shows steady progress.');
    assert.equal(openedEvaluation.evaluation_version, createdEvaluation.evaluation_version);
    await evaluationApi(secondTeacherAccount, `/student/${eligible[0]}`, 'GET', undefined, 400);
    await evaluationApi(outsider, evaluationUrl, 'GET', undefined, 403);
    const { evaluation: updatedEvaluation } = await evaluationApi(host, '/submit', 'POST', {
      ...evaluationPayload, evaluationVersion: openedEvaluation.evaluation_version, comments: 'Updated comments.',
    });
    assert.equal(updatedEvaluation.id, createdEvaluation.id);
    const staleEvaluation = await evaluationApi(host, '/submit', 'POST', {
      ...evaluationPayload, evaluationVersion: openedEvaluation.evaluation_version,
    }, 409);
    assert.equal(staleEvaluation.code, 'EVALUATION_CHANGED');
    const teacherGrades = (await evaluationApi(secondTeacherAccount, '/teacher/my-batch')).groups;
    const teacherPlacement = teacherGrades.find(({ batch_id }) => batch_id === batch);
    assert.equal(teacherPlacement.partner_institution_id, partner.id);
    assert.equal(teacherPlacement.students[0].evaluation.id, createdEvaluation.id);
    assert.equal(Number(teacherPlacement.students[0].evaluation.overall_percentage), 80);
    assert.equal(teacherPlacement.students[0].evaluation.comments, 'Updated comments.');
    assert.ok(teacherPlacement.students[0].evaluation.updated_at);
    const outsideGrades = (await evaluationApi(outsideTeacherAccount, '/teacher/my-batch')).groups;
    assert.equal(outsideGrades.some(({ batch_id }) => batch_id === batch), false);
    await query('DELETE FROM student_attendance WHERE student_id = $1 AND teacher_batch_id = $2 AND date = ANY($3::date[])',
      [eligible[0], batch, historicalDays]);
    await setEvaluationSchedule(weekdays.slice(1, 11), previousStart.deployment_started_on);

    const certificateApi = (actor, path, method = 'GET', body, expected = 200) =>
      call(actor, '/certificate' + path, method, body, expected, 'supervisor');
    const appealApi = (actor, path, method = 'GET', body, expected = 200) =>
      call(actor, path, method, body, expected, 'appeals');
    const deploymentQuery = `?deploymentRequestId=${regrouped.id}`;
    const certificateAction = (action) => `/${action}/${student.id}${deploymentQuery}`;
    await query(`INSERT INTO certificate_templates (supervisor_id, teacher_batch_id, school_name)
      VALUES ($1,$2,'Previous partner design')`, [host.id, batch]);
    await pool.query(readFileSync(join(__dirname, '../db/migrations/048_partner_institution_certificates.sql'), 'utf8'));
    const assignedCertificates = await certificateApi(host, '/eligible?all=true');
    const certificateStudent = assignedCertificates.eligible.find(({ student_id }) => student_id === eligible[0]);
    assert.equal(certificateStudent.partner_institution_id, partner.id);
    assert.equal(certificateStudent.partner_institution_name, tag);
    assert.equal(certificateStudent.deployment_request_id, regrouped.id);
    assert.equal(certificateStudent.completed, false);
    assert.equal(certificateStudent.hours.required, 80);
    assert.ok(certificateStudent.hours.credited < certificateStudent.hours.required);
    assert.ok(!(await certificateApi(outsider, '/eligible?all=true')).eligible.some(({ student_id }) => student_id === eligible[0]));
    await certificateApi(outsider, certificateAction('force'), 'POST', undefined, 404);
    await certificateApi(host, certificateAction('force'), 'POST', undefined, 404);
    assert.match((await certificateApi(host, certificateAction('generate'), 'POST', undefined, 400)).error, /required immersion hours/);
    await certificateApi(host, '/template/me?institutionId=' + empty.id, 'GET', undefined, 403);
    await certificateApi(host, '/template/me', 'PUT', { partner_institution_id: 'invalid' }, 400);

    const designQuery = '/template/me?institutionId=' + partner.id;
    const previousDesign = await certificateApi(host, designQuery);
    assert.equal(previousDesign.company_name, tag);
    assert.equal(previousDesign.school_name, 'Previous partner design');
    const template = await certificateApi(host, '/template/me', 'PUT', {
      partner_institution_id: partner.id, company_name: 'Unrelated host', school_name: 'Partner certificate design',
    });
    assert.equal(template.company_name, tag);
    assert.equal((await certificateApi(host, designQuery)).school_name, template.school_name);

    const cloudinary = require('../db/cloudinary');
    const uploads = new Map();
    const previousUpload = cloudinary.uploader.upload_stream;
    const previousDestroy = cloudinary.uploader.destroy;
    const previousCertificateUrl = cloudinary.private_download_url;
    const previousCertificateFetch = global.fetch;
    cloudinary.uploader.upload_stream = ({ public_id, type, resource_type }, callback) => {
      assert.equal(type, 'authenticated');
      assert.equal(resource_type, 'raw');
      assert.match(public_id, /\.pdf$/);
      const chunks = [];
      return new Writable({
        write(chunk, encoding, done) { chunks.push(chunk); done(); },
        final(done) {
          uploads.set(public_id, Buffer.concat(chunks));
          callback(null, { public_id, secure_url: `https://example.test/raw/authenticated/${public_id}` });
          done();
        },
      });
    };
    cloudinary.uploader.destroy = async (id, options) => {
      assert.equal(options.type, 'authenticated');
      uploads.delete(id);
    };
    const fakeStorage = 'https://example.test/certificates/';
    cloudinary.private_download_url = (publicId, format, options) => {
      assert.equal(format, '');
      assert.equal(options.resource_type, 'raw');
      assert.equal(options.type, 'authenticated');
      return fakeStorage + publicId;
    };
    global.fetch = (url, options) => {
      if (typeof url !== 'string' || !url.startsWith(fakeStorage)) return previousCertificateFetch(url, options);
      const pdf = uploads.get(url.slice(fakeStorage.length));
      return Promise.resolve(pdf ? new Response(pdf) : new Response(null, { status: 404 }));
    };
    const appealDraft = { evaluationId: createdEvaluation.id, categoryId: cooperation.id, reason: 'Review the rating.' };
    try {
      const legacyNumber = `CERT-FORCE-${tag}`;
      const legacyPublicId = `${legacyNumber}.pdf`;
      const legacyPdf = Buffer.from('%PDF-1.4 legacy certificate fixture');
      uploads.set(legacyPublicId, legacyPdf);
      const legacy = await query(`INSERT INTO certificates
        (student_id, full_name, certificate_number, completion_date, requirements_status, documentation_status,
        attendance_days, issued_by, cloudinary_public_id, cloudinary_url, teacher_batch_id, deployment_request_id, partner_institution_id)
        VALUES ($1, 'Test Student', $2, $3, 'Forced', 'Pending', 0, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [eligible[0], legacyNumber, today, host.id, legacyPublicId, `https://example.test/raw/authenticated/${legacyPublicId}`,
        batch, regrouped.id, partner.id]);
      const forcedJourney = await call(student, '/journey');
      assert.equal(forcedJourney.stages.post, 'locked');
      assert.equal(forcedJourney.certificate.id, legacy.id);
      assert.equal(forcedJourney.certificate.forced, true);
      const forcedDownload = await fetch(base + '/certificate/me/download?certificateId=' + legacy.id, {
        headers: { Authorization: 'Bearer ' + generateAccessToken(student) },
      });
      assert.equal(forcedDownload.status, 200);
      assert.deepEqual(Buffer.from(await forcedDownload.arrayBuffer()), legacyPdf);
      await evaluationApi(student, '/me', 'GET', undefined, 403);
      const forcedRow = (await certificateApi(host, '/eligible?all=true')).eligible.find(({ student_id }) => student_id === eligible[0]);
      assert.equal(forcedRow.can_undo, true);
      await certificateApi(outsider, certificateAction('undo'), 'DELETE', undefined, 403);
      await certificateApi(host, certificateAction('undo'), 'DELETE');
      assert.equal(uploads.size, 0);
      await call(student, '/me/download', 'GET', undefined, 403, 'certificate');
      await appealApi(student, '/', 'POST', appealDraft, 403);

      // Make the fixture's agreed workdays historical so the student can enter Post-Immersion.
      await query("UPDATE deployment_requests SET confirmed_schedule = jsonb_set(confirmed_schedule, '{dates}', $2::jsonb) WHERE id = $1",
        [regrouped.id, JSON.stringify(historicalDays)]);
      const original = await query('SELECT deployment_started_on FROM teacher_batch_students WHERE teacher_batch_id = $1 AND student_id = $2',
        [batch, eligible[0]]);
      await query('UPDATE teacher_batch_students SET deployment_started_on = $3 WHERE teacher_batch_id = $1 AND student_id = $2',
        [batch, eligible[0], historicalDays[0]]);
      await query(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status, check_in_time, check_out_time)
        SELECT $1, $2, day, 'present', day + time '08:00', day + time '17:00' FROM unnest($3::date[]) day`,
      [eligible[0], batch, historicalDays]);
      await query(`INSERT INTO student_daily_documentation (student_id, teacher_batch_id, date, day_number, reasoning, status)
        SELECT $1, $2, day, ord, 'Reviewed daily documentation', 'graded'
        FROM unnest($3::date[]) WITH ORDINALITY dates(day, ord)`, [eligible[0], batch, historicalDays]);

      assert.equal((await call(student, '/journey')).stages.post, 'completed');
      assert.deepEqual((await completionFor(school)).documentation,
        { completed: historicalDays.length, total: historicalDays.length });
      const { id: pastCertificateId } = await query(`INSERT INTO certificates
        (student_id, full_name, certificate_number, completion_date, requirements_status, documentation_status,
         attendance_days, issued_by, cloudinary_public_id, cloudinary_url, teacher_batch_id)
        VALUES ($1, 'Test Student', $2, $3, 'Approved', 'Verified', 10, $4, $2, 'https://example.test/old.pdf', $5)
        RETURNING id`, [eligible[0], `past-${tag}`, historicalDays[0], host.id, legacyBatch.id]);
      assert.equal((await call(student, '/journey')).certificate.issued, false);
      await call(student, '/me', 'GET', undefined, 404, 'certificate');
      await call(student, '/me/download', 'GET', undefined, 404, 'certificate');
      await query('DELETE FROM certificates WHERE id = $1', [pastCertificateId]);
      const currentOverview = await teacherOverview(secondTeacherAccount);
      assert.equal(currentOverview.present_count, 1);
      assert.deepEqual(currentOverview.documentation.find(({ student_id }) => student_id === eligible[0]),
        { student_id: eligible[0], total_docs: 10, graded_count: 10, pending_count: 0 });
      assert.equal((await evaluationApi(student, '/me')).evaluation.partner_institution_id, partner.id);
      const feedbackPath = '/immersion-feedback';
      const { criteria: feedbackCriteria, placements: feedbackPlacements } = await evaluationApi(student, feedbackPath + '/form');
      assert.deepEqual(feedbackPlacements.map(({ deployment_id }) => deployment_id), [regrouped.id]);
      const feedback = {
        deploymentId: regrouped.id,
        version: feedbackCriteria.version,
        ratings: {
          institution: feedbackCriteria.institution.map(() => 5),
          supervisor: feedbackCriteria.supervisor.map(() => 4),
        },
      };
      await evaluationApi(student, feedbackPath + '/submit', 'POST', { ...feedback, version: feedback.version + 1 }, 409);
      assert.deepEqual((await Promise.all([
        evaluationApi(student, feedbackPath + '/submit', 'POST', feedback, null),
        evaluationApi(student, feedbackPath + '/submit', 'POST', feedback, null),
      ])).sort(), [200, 409]);
      assert.ok((await evaluationApi(student, feedbackPath + '/form')).placements[0].submitted_at);
      await appealApi(student, '/supervisor', 'GET', undefined, 403);
      await appealApi(student, '/', 'POST', { ...appealDraft, categoryId: 2147483647 }, 400);
      assert.deepEqual((await Promise.all([
        appealApi(student, '/', 'POST', appealDraft, null),
        appealApi(student, '/', 'POST', appealDraft, null),
      ])).sort(), [201, 409]);
      const { appeals: [appeal] } = await appealApi(host, '/supervisor');
      assert.equal(appeal.partner_institution_id, partner.id);
      assert.equal(appeal.category_name, cooperation.category_name);
      assert.equal(appeal.deployment_request_id, regrouped.id);
      const reply = `/${appeal.id}/respond`;
      const resolution = { status: 'approved', response: 'I will review the rating.' };
      assert.deepEqual((await appealApi(outsider, '/supervisor')).appeals, []);
      await appealApi(outsider, reply, 'PATCH', resolution, 404);
      await appealApi(host, reply, 'PATCH', { ...resolution, response: ' ' }, 400);
      assert.deepEqual((await Promise.all([
        appealApi(host, reply, 'PATCH', resolution, null),
        appealApi(host, reply, 'PATCH', resolution, null),
      ])).sort(), [200, 409]);
      const { appeals: [myAppeal] } = await appealApi(student, '/my');
      assert.equal(myAppeal.status, 'approved');
      assert.equal(myAppeal.supervisor_response, resolution.response);
      const { appeal: declined } = await appealApi(student, '/', 'POST', { ...appealDraft, categoryId: workQuality.id }, 201);
      await appealApi(host, `/${declined.id}/respond`, 'PATCH', { status: 'rejected', response: 'Rating confirmed.' });
      assert.ok((await appealApi(student, '/my')).appeals.some((item) => item.id === declined.id && item.status === 'rejected'));

      const { id: legacyEvaluation } = await query(`INSERT INTO student_evaluations
        (student_id, evaluator_id, batch_id, overall_percentage) VALUES ($1,$2,$3,80) RETURNING id`,
      [eligible[0], host.id, legacyBatch.id]);
      await query('INSERT INTO teacher_batch_students (teacher_batch_id, student_id) VALUES ($1, $2)', [legacyBatch.id, eligible[0]]);
      const myEvaluations = await evaluationApi(student, '/me');
      assert.ok(myEvaluations.evaluations.some(({ id }) => id === legacyEvaluation));
      assert.equal(myEvaluations.evaluation.id, createdEvaluation.id);
      await appealApi(student, '/', 'POST', { ...appealDraft, evaluationId: legacyEvaluation, categoryId: null }, 404);
      await query('DELETE FROM student_evaluations WHERE id = $1', [legacyEvaluation]);
      await query('DELETE FROM teacher_batch_students WHERE teacher_batch_id = $1 AND student_id = $2', [legacyBatch.id, eligible[0]]);
      const notifications = (await pool.query(`SELECT user_id, action_url FROM notifications
        WHERE entity_type = 'grade_appeal' AND entity_id = $1 ORDER BY id`, [appeal.id])).rows;
      assert.deepEqual(notifications, [
        { user_id: host.id, action_url: '/dashboard/supervisor/grade-appeals' },
        { user_id: student.id, action_url: '/dashboard/student/post-immersion/evaluation' },
      ]);

      const eligibleCertificates = await certificateApi(host, '/eligible');
      assert.ok(eligibleCertificates.eligible.some(({ student_id }) => student_id === eligible[0]));
      assert.deepEqual((await Promise.all([
        certificateApi(host, certificateAction('generate'), 'POST', undefined, null),
        certificateApi(host, certificateAction('generate'), 'POST', undefined, null),
      ])).sort(), [200, 201]);
      assert.equal(uploads.size, 1);
      const issued = await query('SELECT * FROM certificates WHERE student_id = $1', [eligible[0]]);
      assert.equal(issued.deployment_request_id, regrouped.id);
      assert.equal(issued.partner_institution_id, partner.id);
      assert.equal(issued.template_snapshot.school_name, template.school_name);
      assert.equal(issued.attendance_days, 10);
      await certificateApi(host, certificateAction('undo'), 'DELETE', undefined, 404);
      await certificateApi(host, '/template/me', 'PUT', { partner_institution_id: partner.id, school_name: 'New design' });
      assert.equal((await query('SELECT template_snapshot FROM certificates WHERE id = $1', [issued.id])).template_snapshot.school_name, template.school_name);
      assert.equal((await call(student, '/me', 'GET', undefined, 200, 'certificate')).certificate.certificate_number, issued.certificate_number);
      const studentCertificate = (await call(student, '/journey')).certificate;
      assert.equal(studentCertificate.id, issued.id);
      assert.equal(studentCertificate.certificate_number, issued.certificate_number);
      assert.equal(studentCertificate.completion_date, issued.completion_date);
      assert.equal(studentCertificate.partner_institution_name, tag);
      await call(student, '/me/download?certificateId=' + pastCertificateId, 'GET', undefined, 409, 'certificate');
      const download = await fetch(base + '/certificate/me/download', {
        headers: { Authorization: 'Bearer ' + generateAccessToken(student) },
      });
      assert.equal(download.status, 200);
      assert.equal(download.headers.get('content-type'), 'application/pdf');
      assert.match(download.headers.get('cache-control'), /private, no-store/);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), uploads.get(issued.cloudinary_public_id));

      await query("UPDATE deployment_requests SET confirmed_schedule = jsonb_set(confirmed_schedule, '{dates}', $2::jsonb) WHERE id = $1",
        [regrouped.id, JSON.stringify(weekdays.slice(1, 11))]);
      await query('UPDATE teacher_batch_students SET deployment_started_on = $3 WHERE teacher_batch_id = $1 AND student_id = $2',
        [batch, eligible[0], original.deployment_started_on]);
    } finally {
      cloudinary.uploader.upload_stream = previousUpload;
      cloudinary.uploader.destroy = previousDestroy;
      cloudinary.private_download_url = previousCertificateUrl;
      global.fetch = previousCertificateFetch;
    }
    const trail = (await read(school, draft)).history;
    assert.ok(trail.some(({ action, after_state }) => action === 'counterproposal_accepted' && after_state.agreement.supervisor_id === host.id));
    const scheduled = await query('SELECT confirmed_schedule FROM deployment_requests WHERE id = $1', [regrouped.id]);
    const completedOn = dateAfter(today, -1);
    try {
      await query(`UPDATE deployment_requests
        SET confirmed_schedule = confirmed_schedule || jsonb_build_object('start', $2::text, 'end', $3::text)
        WHERE id = $1`, [regrouped.id, historicalDays[0], completedOn]);
      const completed = (await read(school, closedPath)).requests.find(({ id }) => id === regrouped.id);
      assert.equal(completed?.status, 'completed');
      assert.equal(completed.closed_at, completedOn);
    } finally {
      await query('UPDATE deployment_requests SET confirmed_schedule = $2 WHERE id = $1',
        [regrouped.id, scheduled.confirmed_schedule]);
    }
    await call(school, '/deployment-requests/me', 'GET', undefined, 404);

    const previousSendMail = mailer.sendMail;
    const previousMailConfigError = mailer.mailConfigError;
    const sentMail = [];
    mailer.sendMail = async (message) => { sentMail.push(message); return { sent: true }; };
    mailer.mailConfigError = () => null;
    try {
      const email = `teacher-upload-${tag}@example.test`;
      const studentNumber = `UPLOAD-${tag}`;
      const workbook = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(workbook, xlsx.utils.json_to_sheet([{
        'Student ID': studentNumber, 'First Name': 'Uploaded', 'Last Name': 'Student', Email: email,
        Section: '12-A', Strand: 'STEM', 'Contact Number': '09123456789', Gender: 'Female',
      }]), 'Students');
      const file = xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });
      async function upload(actor, expected) {
        const body = new FormData();
        body.append('file', new Blob([file], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'students.xlsx');
        const response = await fetch(`${base}/coordinator/students/upload`, {
          method: 'POST', headers: { Authorization: `Bearer ${generateAccessToken(actor)}`, Cookie: cookie, 'X-CSRF-Token': csrf }, body,
        });
        const data = await response.json();
        assert.equal(response.status, expected, JSON.stringify(data));
        return data;
      }
      await upload(school, 403);
      const uploaded = await upload(teacherAccount, 200);
      assert.equal(uploaded.results.success, 1);
      assert.equal(uploaded.results.credentialsSent, 1);
      assert.equal((await upload(teacherAccount, 200)).results.failed, 1);
      const row = await query(`SELECT s.id, s.user_id, s.intake_teacher_id, s.uploaded_by_teacher_id, u.status, u.immersion_period_id
        FROM students s JOIN users u ON u.id = s.user_id WHERE u.email = $1`, [email]);
      assert.equal(row.intake_teacher_id, teacherAccount.id);
      assert.equal(row.uploaded_by_teacher_id, teacherAccount.id);
      assert.equal(row.immersion_period_id, period.id);
      assert.equal(row.status, 'pending_activation');
      const intake = (actor) => call(actor, '/students/pending', 'GET', undefined, 200, 'coordinator');
      assert.ok((await intake(teacherAccount)).students.some(({ id }) => id === row.user_id));
      assert.ok(!(await intake(outsideTeacherAccount)).students.some(({ id }) => id === row.user_id));
      await call(outsideTeacherAccount, `/students/${row.user_id}/resend-approval`, 'POST', undefined, 404, 'coordinator');
      await call(teacherAccount, `/students/${row.user_id}/resend-approval`, 'POST', undefined, 200, 'coordinator');
      await call(school, `/students/${row.user_id}/email`, 'PUT', { email }, 403);
      const reportPath = `/students/${row.user_id}/reports`;
      const report = { reason: 'other', comments: 'Sample account issue for admin review.' };
      await call(school, reportPath, 'POST', report, 403);
      await call(outsideTeacherAccount, reportPath, 'POST', report, 404, 'coordinator');
      await call(teacherAccount, reportPath, 'POST', report, 201, 'coordinator');
      assert.ok((await call(monitoringAdmin, '/account-problems')).reports.some((entry) => entry.student_user_id === row.user_id
        && entry.reported_by === 'Teacher Test'));
      const listed = await call(school, '/students/all?search=' + encodeURIComponent(email));
      assert.equal(listed.students[0].uploaded_by_teacher, 'Teacher Test');
      assert.equal(listed.students[0].requirements_completed, false);

      const legacy = await user('student', 'legacy-intake', period.id);
      await query(`INSERT INTO students (user_id, first_name, last_name, student_number) VALUES ($1, 'Legacy', 'Student', $2)`,
        [legacy.id, `LEGACY-${tag}`]);
      await call(teacherAccount, '/students/claim', 'POST', { studentNumber: `LEGACY-${tag}`, email: legacy.email }, 200, 'coordinator');
      await call(outsideTeacherAccount, '/students/claim', 'POST', { studentNumber: `LEGACY-${tag}`, email: legacy.email }, 404, 'coordinator');
      const legacyOwnership = await query('SELECT intake_teacher_id, uploaded_by_teacher_id FROM students WHERE user_id = $1', [legacy.id]);
      assert.equal(legacyOwnership.intake_teacher_id, teacherAccount.id);
      assert.equal(legacyOwnership.uploaded_by_teacher_id, null);

      // Give the uploaded student an activated test session, then submit through the student API.
      await query(`UPDATE students SET birthdate='2007-02-01', age=18, home_address='Sample address',
        career_goal='Sample goal', industry_reason='Sample reason', guardian_name='Sample guardian',
        guardian_relationship='Parent', guardian_contact='09123456789', guardian_email='guardian@example.test',
        guardian_address='Sample address', emergency_contact='Sample contact', emergency_contact_number='09123456789'
        WHERE id = $1`, [row.id]);
      const uploadedAccount = await query(`UPDATE users SET status = 'approved', terms_accepted = TRUE
        WHERE id = $1 RETURNING id, email, role`, [row.user_id]);
      const uploadedStudent = await withSession(uploadedAccount);
      const { submission } = await call(uploadedStudent, '/requirements/me');
      const types = await getActiveDocumentTypes(pool);
      const fileTypes = types.filter(({ input_type }) => input_type === 'file');
      for (const type of fileTypes) {
        await query(`INSERT INTO student_documents (student_id,submission_id,document_type_id,original_name,mime_type,cloudinary_url)
          VALUES ($1,$2,$3,$4,'image/png','https://example.test/fixture.png')`, [row.id, submission.id, type.id, `${type.code}.png`]);
      }
      const submitted = await call(uploadedStudent, '/requirements/me/submit', 'POST', {});
      assert.ok(submitted.submission.submitted_at);
      assert.ok((await listFinishedRecords(teacherAccount.id)).archived.some(({ key }) => key === finishedKey));
      const listPath = '/submissions?search=' + encodeURIComponent(email);
      const detailPath = `/requirements/${row.id}`;
      const decisionPath = `/submissions/${submission.id}/review`;
      const teacher = (actor, path, method = 'GET', body, expected = 200) => call(actor, path, method, body, expected, 'coordinator');
      assert.equal((await teacher(teacherAccount, listPath)).submissions.length, 1);
      assert.deepEqual((await teacher(outsideTeacherAccount, listPath)).submissions, []);
      async function requirementsExport(actor) {
        const response = await fetch(`${base}/coordinator/submissions/export?search=${encodeURIComponent(email)}`, {
          headers: { Authorization: `Bearer ${generateAccessToken(actor)}` },
        });
        assert.equal(response.status, 200);
        const exportBook = xlsx.read(Buffer.from(await response.arrayBuffer()));
        return xlsx.utils.sheet_to_json(exportBook.Sheets[exportBook.SheetNames[0]]);
      }
      assert.equal((await requirementsExport(teacherAccount))[0]['Student ID'], studentNumber);
      assert.deepEqual(await requirementsExport(outsideTeacherAccount), []);
      assert.deepEqual((await call(school, listPath)).submissions, []);
      await call(school, detailPath, 'GET', undefined, 404);
      await teacher(outsideTeacherAccount, detailPath, 'GET', undefined, 404);
      await teacher(outsideTeacherAccount, decisionPath, 'POST', { status: 'Approved' }, 404);
      await call(school, decisionPath, 'POST', { status: 'Approved' }, 403);
      await call(school, '/document-types', 'POST', { name: 'Unauthorized' }, 403);
      await teacher(teacherAccount, decisionPath, 'POST', { status: 'Approved' }, 400);
      for (const type of types) {
        await teacher(teacherAccount, `/submissions/${submission.id}/requirements/${type.id}/review`, 'PUT', { status: 'APPROVED' });
      }
      await teacher(teacherAccount, decisionPath, 'POST', { status: 'Approved', remarks: 'All files reviewed.' });
      assert.equal((await call(school, listPath)).submissions[0].status, 'Approved');
      const original = await query('SELECT updated_at FROM student_requirement_submissions WHERE id = $1', [submission.id]);
      const approvedView = await call(school, detailPath);
      assert.equal(approvedView.submission.reviewed_by, teacherAccount.id);
      assert.equal(approvedView.submission.reviewed_by_name, 'Teacher Test');
      assert.deepEqual(approvedView.documents.map(({ original_name }) => original_name).sort(), fileTypes.map(({ code }) => `${code}.png`).sort());
      assert.deepEqual(await query('SELECT updated_at FROM student_requirement_submissions WHERE id = $1', [submission.id]), original);
      assert.equal((await call(school, '/students/all?search=' + encodeURIComponent(email))).students[0].requirements_completed, true);
      await teacher(teacherAccount, decisionPath, 'POST', { status: 'Hold' });
      assert.deepEqual((await call(school, listPath)).submissions, []);
      assert.ok(sentMail.some(({ subject }) => /requirements are approved/i.test(subject)));
    } finally {
      mailer.sendMail = previousSendMail;
      mailer.mailConfigError = previousMailConfigError;
    }

    await assert.rejects(archivePeriod(period.id, school.id), { status: 409 });
    const supervisorArchive = '/batch-archive';
    const archiveKey = `${period.id}:coordinatorBatchId:${replacementBatch.id}`;
    const archiveAction = { action: 'archive', year: 'test', keys: [archiveKey] };
    const originalArchiveEnd = (await read(school, draft)).request.confirmed_schedule.end;
    const updateArchiveEnd = (date) => query(`UPDATE deployment_requests
      SET confirmed_schedule = jsonb_set(confirmed_schedule, '{end}', to_jsonb($2::text))
      WHERE id = $1`, [result.request.id, date]);
    await updateArchiveEnd(today);
    await call(host, supervisorArchive, 'POST', archiveAction, 409);
    await updateArchiveEnd(dateAfter(today, -1));
    const makeup = await query(`INSERT INTO student_makeup_workdays
      (teacher_batch_id, student_id, workdays, hours_remaining, reason, scheduled_by)
      VALUES ($1, $2, ARRAY[$3::date], 8, 'Archive eligibility test', $4) RETURNING id`,
    [batch, eligible[0], weekdays.at(-1), host.id]);
    const archiveMember = await query(`SELECT deployment_ended_on FROM teacher_batch_students
      WHERE teacher_batch_id = $1 AND student_id = $2`, [batch, eligible[0]]);
    // Give the batch-archive fixtures their own request budget on the test server.
    await globalLimiter.resetKey('127.0.0.1');
    await writeLimiter.resetKey('127.0.0.1');
    const setPlacementEnd = (date) => query(`UPDATE teacher_batch_students SET deployment_ended_on = $3
      WHERE teacher_batch_id = $1 AND student_id = $2`, [batch, eligible[0], date]);
    try {
      await call(host, supervisorArchive, 'POST', archiveAction, 409);
      await setPlacementEnd(weekdays.at(-1));
      const { batches: listed } = await call(host, supervisorArchive);
      assert.equal(listed.find(({ key }) => key === archiveKey).eligible, true);
    } finally {
      await setPlacementEnd(archiveMember.deployment_ended_on);
      await query('DELETE FROM student_makeup_workdays WHERE id = $1', [makeup.id]);
    }
    const { schedule_amendment: previousAmendment } = (await read(school, draft)).request;
    await query("UPDATE deployment_requests SET schedule_amendment = '{}'::jsonb WHERE id = $1", [result.request.id]);
    try {
      await call(host, supervisorArchive, 'POST', archiveAction, 409);
    } finally {
      await query('UPDATE deployment_requests SET schedule_amendment = $2 WHERE id = $1', [result.request.id, previousAmendment]);
    }
    await call(outsider, supervisorArchive, 'POST', archiveAction, 404);
    await call(host, supervisorArchive, 'POST', { ...archiveAction, year: 'Other school year' }, 404);
    const detailsUrl = `${supervisorArchive}/${encodeURIComponent(archiveKey)}`;
    await call(outsider, detailsUrl, 'GET', undefined, 404);
    await call(school, detailsUrl, 'GET', undefined, 403, 'supervisor');
    const { confirmed_schedule: archiveSchedule } = (await read(school, draft)).request;
    await query(`UPDATE deployment_requests SET confirmed_schedule = confirmed_schedule || $2::jsonb WHERE id = $1`,
      [result.request.id, { student_ids: eligible }]);
    try {
      const { batches: listed } = await call(host, supervisorArchive);
      const visibleSchedule = listed.find(({ key }) => key === archiveKey).deployments[0].confirmed_schedule;
      assert.equal(visibleSchedule.student_ids, undefined);
      assert.equal(visibleSchedule.start, archiveSchedule.start);
    } finally {
      await query('UPDATE deployment_requests SET confirmed_schedule = $2 WHERE id = $1', [result.request.id, archiveSchedule]);
    }
    const archiveDetails = await call(host, detailsUrl);
    assert.equal(archiveDetails.batch.eligible, true);
    assert.ok(archiveDetails.deployments.some(({ students }) => students.some(({ student_id }) => student_id === eligible[0])));
    const teacherArchive = '/teacher/batch-archive';
    const teacherArchiveDetail = `${teacherArchive}/${encodeURIComponent(archiveKey)}`;
    const teacherArchiveCall = (actor, path, method = 'GET', body, status = 200) =>
      call(actor, path, method, body, status, 'coordinator');
    const teacherBatchDetails = await teacherArchiveCall(secondTeacherAccount, teacherArchiveDetail);
    assert.equal(teacherBatchDetails.batch.eligible, true);
    const teacherReview = `${teacherArchive}/review`;
    const teacherSelection = { keys: [archiveKey], year: archiveAction.year };
    const { warnings: [warning] } = await teacherArchiveCall(secondTeacherAccount, teacherReview, 'POST', teacherSelection);
    assert.equal(warning.key, archiveKey);
    assert.ok(Number.isInteger(warning.incompleteDocumentation));
    assert.deepEqual(Object.keys(warning).sort(),
      ['incompleteDocumentation', 'incompleteHours', 'key', 'missingEvaluations', 'pendingAppeals']);
    await teacherArchiveCall(outsideTeacherAccount, teacherReview, 'POST', teacherSelection, 404);
    await teacherArchiveCall(secondTeacherAccount, teacherReview, 'POST', { ...teacherSelection, year: 'Wrong year' }, 404);
    assert.equal((await teacherArchiveCall(secondTeacherAccount,
      `${teacherArchiveDetail}/placements/${batch}/students/${eligible[0]}`)).student.student_id, eligible[0]);
    await teacherArchiveCall(outsideTeacherAccount, teacherArchiveDetail, 'GET', undefined, 404);
    await assert.rejects(changeSupervisorArchive(outsideTeacherAccount.id, archiveAction, 'teacher'), { status: 404 });
    const intakeBeforeArchive = await teacherArchiveCall(teacherAccount, '/students/pending');
    const requirementsBeforeArchive = await teacherArchiveCall(teacherAccount, '/submissions');
    const teacherArchived = await teacherArchiveCall(teacherAccount, teacherArchive, 'POST', archiveAction);
    assert.ok(teacherArchived.batches.find(({ key }) => key === archiveKey).archivedAt);
    assert.equal((await teacherArchiveCall(secondTeacherAccount, teacherArchiveDetail)).batch.archivedAt, null);
    assert.equal((await call(host, detailsUrl)).batch.archivedAt, null);
    assert.deepEqual(await teacherArchiveCall(teacherAccount, '/students/pending'), intakeBeforeArchive);
    assert.deepEqual(await teacherArchiveCall(teacherAccount, '/submissions'), requirementsBeforeArchive);

    // Each role can restore the shared batch while it stays archived for the other.
    const archived = await call(host, supervisorArchive, 'POST', archiveAction);
    const supervisorArchivedAt = archived.batches.find(({ key }) => key === archiveKey).archivedAt;
    assert.ok(supervisorArchivedAt);
    const teacherRestored = await changeSupervisorArchive(teacherAccount.id, { ...archiveAction, action: 'restore' }, 'teacher');
    assert.equal(teacherRestored.batches.find(({ key }) => key === archiveKey).archivedAt, null);
    assert.equal(teacherRestored.batches.find(({ key }) => key === archiveKey).year, archiveAction.year);
    assert.equal((await call(host, detailsUrl)).batch.archivedAt, supervisorArchivedAt);
    const teacherRearchived = await changeSupervisorArchive(teacherAccount.id, archiveAction, 'teacher');
    const teacherArchivedAt = teacherRearchived.batches.find(({ key }) => key === archiveKey).archivedAt;
    assert.ok(teacherArchivedAt);
    const restored = await call(host, supervisorArchive, 'POST', { ...archiveAction, action: 'restore' });
    assert.equal(restored.batches.find(({ key }) => key === archiveKey).archivedAt, null);
    assert.equal(restored.batches.find(({ key }) => key === archiveKey).year, archiveAction.year);
    const teacherAfterSupervisorRestore = await teacherArchiveCall(teacherAccount, teacherArchiveDetail);
    assert.equal(teacherAfterSupervisorRestore.batch.archivedAt, teacherArchivedAt.toISOString());
    const { request: otherPlacement } = await read(school, next);
    const otherKey = `${period.id}:coordinatorBatchId:${secondBatch.id}`;
    const pastPeriod = await query(`INSERT INTO immersion_periods (period_name, academic_year, semester, start_date, end_date, status, is_active)
      VALUES ('Previous year', 'Previous school year', 'test', $1, $2, 'completed', false) RETURNING id`,
    [dateAfter(today, -120), dateAfter(today, -60)]);
    try {
      await query('UPDATE teacher_batches SET supervisor_id = $2 WHERE id = $1', [otherPlacement.teacher_batch_id, host.id]);
      await query(`UPDATE deployment_requests SET supervisor_id = $2,
        confirmed_schedule = jsonb_set(confirmed_schedule, '{end}', to_jsonb($3::text)) WHERE id = $1`,
      [otherPlacement.id, host.id, dateAfter(today, -1)]);
      const bulk = { ...archiveAction, keys: [archiveKey, otherKey] };
      const bulkResult = await call(host, supervisorArchive, 'POST', bulk);
      assert.ok(bulk.keys.every((key) => bulkResult.batches.find((batch) => batch.key === key).archivedAt));
      await call(host, supervisorArchive, 'POST', { ...bulk, action: 'restore' });
      await query('UPDATE deployment_requests SET immersion_period_id = $2 WHERE id = $1', [otherPlacement.id, pastPeriod.id]);
      await query('UPDATE teacher_batches SET immersion_period_id = $2 WHERE id = $1', [otherPlacement.teacher_batch_id, pastPeriod.id]);
      const historicKey = `${pastPeriod.id}:coordinatorBatchId:${secondBatch.id}`;
      await call(host, supervisorArchive, 'POST', { ...bulk, keys: [archiveKey, historicKey] }, 404);
      assert.equal((await call(host, detailsUrl)).batch.archivedAt, null);
      const priorYear = { action: 'archive', year: 'Previous school year', keys: [historicKey] };
      await call(host, supervisorArchive, 'POST', priorYear);
      const priorRestore = await call(host, supervisorArchive, 'POST', { ...priorYear, action: 'restore' });
      const historicBatch = priorRestore.batches.find(({ key }) => key === historicKey);
      assert.equal(historicBatch.archivedAt, null);
      assert.equal(historicBatch.year, priorYear.year);
      assert.equal(historicBatch.filters.immersionPeriodId, pastPeriod.id);
    } finally {
      await query('UPDATE teacher_batches SET supervisor_id = $2, immersion_period_id = $3 WHERE id = $1',
        [otherPlacement.teacher_batch_id, nextHost.id, period.id]);
      await query('UPDATE deployment_requests SET supervisor_id = $2, immersion_period_id = $3, confirmed_schedule = $4 WHERE id = $1',
        [otherPlacement.id, nextHost.id, period.id, otherPlacement.confirmed_schedule]);
    }
    await call(host, supervisorArchive, 'POST', archiveAction);
    await updateArchiveEnd(dateAfter(today, 1));
    const reopened = await call(host, supervisorArchive);
    assert.equal(reopened.batches.find(({ key }) => key === archiveKey).archivedAt, null);
    assert.equal((await teacherArchiveCall(teacherAccount, teacherArchiveDetail)).batch.archivedAt, null);
    assert.equal((await query(`SELECT action FROM supervisor_batch_archive_events
      WHERE supervisor_id = $1 AND batch_key = $2 ORDER BY id DESC LIMIT 1`, [host.id, archiveKey])).action, 'reopen');
    await updateArchiveEnd(dateAfter(today, -1));
    await call(host, supervisorArchive, 'POST', archiveAction);
    await updateArchiveEnd(originalArchiveEnd);

    for (const open of [draft, next, counterBoth, `${prefix}/${previousRequest.id}`]) {
      const { request } = await read(school, open);
      await amend(school, open, 'cancel', { revision: request.revision, reason: 'Close test deployment' });
    }
    await query('UPDATE immersion_periods SET start_date = $2, end_date = $3 WHERE id = $1',
      [period.id, dateAfter(today, -90), dateAfter(today, -1)]);
    await query('UPDATE users SET immersion_period_id = $2 WHERE id = $1', [student.id, returningPeriod.id]);
    const beforeArchive = (await getPeriodAnalytics()).periods.find(({ id }) => id === period.id);
    assert.ok(beforeArchive.students > 0);
    assert.ok(beforeArchive.attendanceRecords > 0);
    assert.ok(beforeArchive.requirementSubmissions > 0);
    const archive = await archivePeriod(period.id, school.id);
    assert.equal((await call(school, coordinatorStudentHistory)).retired, true);
    assert.ok((await coordinatorArchive()).archivedBatches.some(({ key, retired }) => key === coordinatorBatchKey && retired));
    await call(school, coordinatorFilePath, 'GET', undefined, 404);
    await coordinatorArchiveChange({ ...coordinatorStudentAction, action: 'restore' }, 409);
    const retiredStudentRecord = await call(teacherAccount, finishedDetailsPath, 'GET', undefined, 200, 'coordinator');
    assert.equal(retiredStudentRecord.retired, true);
    assert.ok(retiredStudentRecord.checklist.every(({ documents }) => documents.every(({ available }) => !available)));
    await call(teacherAccount, finishedDownloadPath, 'GET', undefined, 404, 'coordinator');
    const returningRequirements = await call(student, '/requirements/me');
    assert.equal(returningRequirements.submission.immersion_period_id, returningPeriod.id);
    assert.equal(returningRequirements.submission.status, 'Pending');
    await assert.rejects(changeFinishedRecords(teacherAccount.id, { ...finishedAction, action: 'restore' }), { status: 409 });
    const retired = await call(host, detailsUrl);
    assert.equal(retired.batch.retired, true);
    assert.ok(retired.deployments.some(({ students }) => students.some(({ student_id }) => student_id === eligible[0])));
    const retiredForCoTeacher = await teacherArchiveCall(secondTeacherAccount, teacherArchiveDetail);
    assert.equal(retiredForCoTeacher.batch.retired, true);
    assert.ok(retiredForCoTeacher.deployments.some(({ students }) => students.some(({ student_id }) => student_id === eligible[0])));
    await assert.rejects(changeSupervisorArchive(secondTeacherAccount.id, { ...archiveAction, action: 'restore' }, 'teacher'), { status: 409 });
    await teacherArchiveCall(outsideTeacherAccount, teacherArchiveDetail, 'GET', undefined, 404);
    await call(host, supervisorArchive, 'POST', { ...archiveAction, action: 'restore' }, 409);

    const afterArchive = (await getPeriodAnalytics()).periods.find(({ id }) => id === period.id);
    assert.deepEqual(afterArchive, { ...beforeArchive, status: 'archived' });
    assert.ok(await query('SELECT 1 FROM archive_deployment_requests WHERE archive_period_id = $1 AND original_request_id = $2', [archive.archiveId, result.request.id]));
    assert.ok(await query('SELECT 1 FROM users WHERE id = $1', [host.id]));
    const archivedBatches = (await read(school, prefix + '/batches')).batches;
    assert.equal(archivedBatches.length, 2);
    assert.ok(archivedBatches.every(({ deployments }) => deployments.every(({ archived }) => archived)));
    const { students_by_request: archivedRoster } = await read(school, rosterUrl(secondBatch.id));
    const archivedSecondBatch = archivedBatches.find(({ id }) => id === secondBatch.id);
    for (const deployment of archivedSecondBatch.deployments) {
      const students = archivedRoster[deployment.request_id];
      assert.equal(deployment.student_count, students.length);
      assert.equal(deployment.ended_student_count, students.filter(({ deployment_ended_on }) => deployment_ended_on).length);
    }
    assert.deepEqual(archivedRoster[reviewed.request.id].map(({ student_id }) => student_id), [eligible[1], eligible[3]]);
    assert.ok(archivedRoster[alternate.id][0].deployment_ended_on);
    assert.equal(archivedRoster[alternate.id][0].email, undefined);
    assert.deepEqual((await call(school, monitor)).students, []);
    await call(school, monitoringDetail, 'GET', undefined, 404);
    assert.equal(await completionFor(school), undefined);
  } finally {
    rmSync(finishedFilePath, { force: true });
    await getIO().close();
    await pool.end();
  }
});
