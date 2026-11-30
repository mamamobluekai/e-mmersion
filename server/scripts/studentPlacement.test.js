// Run with migrations 058 through 061 applied to a disposable local *_test database.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const xlsx = require('xlsx');

const database = new URL(process.env.DATABASE_URL || 'postgresql://invalid/invalid');
assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname) && database.pathname.endsWith('_test'),
  'DATABASE_URL must point to an isolated local *_test database.');
process.env.DB_SSL = 'false';
process.env.JWT_SECRET = 'local-placement-test-only';

const pool = require('../db');
const { ensureLoginSchema } = require('../services/deviceSessions.service');
const { generateAccessToken } = require('../utils/generateToken');
const { initializeSocket, getIO } = require('../sockets');
const { getBatchScheduleForDate, getStudentSchedules } = require('../controllers/teacherControllers/immersionSchedule.controller');
const { listDeploymentAttendance } = require('../services/deploymentAttendance');
const { getStudentJourney } = require('../services/studentJourney.service');
const { nowInManilaDateOnly } = require('../utils/manilaDate');
const { dateAfter } = require('../services/partnerDeploymentPolicy');
const { loadExcludedDates } = require('../utils/immersionDays');

test('reassignment carries credited work into the same period and isolates curriculum changes', async (t) => {
  const server = require('../app').listen(0, '127.0.0.1');
  await once(server, 'listening');
  initializeSocket(server);
  t.after(async () => { await getIO().close(); await pool.end(); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const health = await fetch(`${base}/health`);
  await health.json();
  const cookie = health.headers.getSetCookie().find((value) => value.startsWith('csrfToken=')).split(';')[0];
  const csrf = cookie.slice('csrfToken='.length);
  await ensureLoginSchema();
  const tag = randomUUID();
  const today = nowInManilaDateOnly();
  const yesterday = dateAfter(today, -1);
  const earlier = dateAfter(today, -2);
  const nextDates = Array.from({ length: 10 }, (_, index) => dateAfter(today, index + 1));
  const receivingDates = [today, ...nextDates];
  const one = async (sql, args = []) => (await pool.query(sql, args)).rows[0];
  const period = await one(`INSERT INTO immersion_periods (period_name, academic_year, semester, start_date, end_date, required_hours)
    VALUES ($1, 'test', 'test', $2, $3, 80) RETURNING id`, [tag, earlier, nextDates.at(-1)]);
  async function user(role, label) {
    const account = await one(`INSERT INTO users (email, password, role, status, terms_accepted, immersion_period_id)
      VALUES ($1, 'test', $2, 'approved', true, $3) RETURNING id, email, role`, [`${tag}-${label}@example.test`, role, period.id]);
    const deviceId = randomUUID();
    const sid = randomUUID();
    await one("INSERT INTO account_devices (id, user_id, registration_hash, info) VALUES ($1::uuid, $2, $1::uuid::text, '{}')",
      [deviceId, account.id]);
    await one(`INSERT INTO account_sessions (id, user_id, device_id, expires_at, authentication_method)
      VALUES ($1, $2, $3, now() + interval '1 hour', 'otp')`, [sid, account.id, deviceId]);
    return { ...account, sid };
  }
  const coordinator = await user('coordinator', 'coordinator');
  const outside = await user('coordinator', 'outside');
  const teacher = await user('teacher', 'teacher');
  const originalHost = await user('supervisor', 'source');
  const receivingHost = await user('supervisor', 'receiving');
  const studentAccount = await user('student', 'student');
  const peerAccount = await user('student', 'peer');
  const coordinatorProfile = await one(`INSERT INTO coordinators (user_id, first_name, last_name)
    VALUES ($1, 'School', 'Coordinator') RETURNING id`, [coordinator.id]);
  const teacherProfile = await one(`INSERT INTO teachers (user_id, first_name, last_name)
    VALUES ($1, 'School', 'Teacher') RETURNING id`, [teacher.id]);
  const student = await one(`INSERT INTO students (user_id, first_name, last_name, track_strand)
    VALUES ($1, 'Transfer', 'Student', 'STEM') RETURNING id`, [studentAccount.id]);
  const peer = await one(`INSERT INTO students (user_id, first_name, last_name, track_strand)
    VALUES ($1, 'Roster', 'Peer', 'STEM') RETURNING id`, [peerAccount.id]);

  async function deploy(host, label, dates, requiredHours = 80) {
    await one(`INSERT INTO supervisors (user_id, first_name, last_name, company_name) VALUES ($1, 'Supervisor', $2, $2)`, [host.id, label]);
    const partner = await one('INSERT INTO partner_institutions (name) VALUES ($1) RETURNING id', [`${label} ${tag}`]);
    const batch = await one(`INSERT INTO teacher_batches (coordinator_id, teacher_id, batch_label, supervisor_id,
      immersion_period_id, partner_institution_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [coordinatorProfile.id, teacherProfile.id, label, host.id, period.id, partner.id]);
    const schedule = { start: dates[0], end: dates.at(-1), dates, required_hours: requiredHours, daily_hours: 8, capacity: 2, strands: ['STEM'] };
    const deployment = await one(`INSERT INTO deployment_requests (coordinator_id, supervisor_id, batch_label, num_students,
      direction, status, teacher_batch_id, workflow_version, partner_institution_id, teacher_id, immersion_period_id,
      confirmed_schedule, agreement, original_proposal)
      VALUES ($1, $2, $3, 2, 'coordinator_to_supervisor', 'approved', $4, 2, $5, $6, $7, $8, '{}', '{}') RETURNING id`,
    [coordinator.id, host.id, label, batch.id, partner.id, teacherProfile.id, period.id, schedule]);
    await one(`INSERT INTO work_immersion_schedules (teacher_batch_id, supervisor_id, duration_type, duration_value,
      start_date, end_date, created_by) VALUES ($1, $2, 'days', $3, $4, $5, $6)`,
    [batch.id, host.id, dates.length, dates[0], dates.at(-1), coordinator.id]);
    return { id: deployment.id, batch: batch.id, first: dates[0], partner: partner.id };
  }

  async function enroll(record, person) {
    await one('INSERT INTO teacher_batch_students (teacher_batch_id, student_id, deployment_started_on) VALUES ($1, $2, $3)',
      [record.batch, person.id, record.first]);
    await one("INSERT INTO partner_student_assignments (deployment_request_id, student_id, status) VALUES ($1, $2, 'accepted')",
      [record.id, person.id]);
  }

  async function call(actor, path, { body, method = 'GET', status = 200 } = {}) {
    const prefix = path === '/journey' ? 'student' :
      /^\/(teacher-partner-institutions|partner-institutions)\//.test(path) ? 'coordinator' :
      path === '/dashboard' || path.startsWith('/batches') || path.startsWith('/students/') ? 'supervisor' :
      path.startsWith('/teacher/') || path.startsWith('/makeup-workdays') ? 'attendance' :
      { student: 'student/placement', teacher: 'attendance/teacher', supervisor: 'supervisor/partner-deployments',
        coordinator: 'coordinator/partner-deployments' }[actor.role];
    const response = await fetch(`${base}/${prefix}${path}`, {
      method,
      headers: { Authorization: `Bearer ${generateAccessToken(actor)}`, 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }

  const source = await deploy(originalHost, 'Company A', [earlier, yesterday, today, ...nextDates.slice(0, 7)]);
  const target = await deploy(receivingHost, 'Company B', receivingDates, 88);
  await enroll(source, student);
  await enroll(target, peer);
  await one(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status, check_in_time, check_out_time)
    VALUES ($1, $2, $3, 'present', $4, $5)`, [student.id, source.batch, yesterday,
    `${yesterday}T08:00:00+08:00`, `${yesterday}T16:00:00+08:00`]);
  await one(`INSERT INTO student_daily_documentation (student_id, teacher_batch_id, date, day_number, status)
    VALUES ($1, $2, $3, 1, 'graded')`, [student.id, source.batch, yesterday]);
  await one(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status, check_in_time)
    VALUES ($1, $2, $3, 'checked_in', $4)`, [peer.id, target.batch, today, `${today}T08:00:00+08:00`]);
  const sourcePath = `/batches/${source.batch}/attendance`;
  const targetPath = `/batches/${target.batch}/attendance`;
  const initialAttendance = await call(originalHost, sourcePath);
  assert.equal(initialAttendance.students[0].days[1].status_label, 'No record');
  assert.equal((await call(receivingHost, targetPath)).students[0].days[1].status_label, 'Checked in');
  const targetProgressPath = `/batches/${target.batch}/progress`;
  const progressPath = (person, deployment) => `/students/${person.id}/progress?batch_id=${deployment.batch}`;
  const peerProgress = (await call(receivingHost, targetProgressPath)).students[0];
  assert.deepEqual(peerProgress.hours, { credited: 0, required: 88, local: 0, remaining: 88 });
  const peerDetail = (await call(receivingHost, progressPath(peer, target))).student;
  assert.equal(peerDetail.days.find(({ date }) => date === today).attendance, 'Checked in');
  assert.equal(peerDetail.days.find(({ date }) => date === nextDates[0]).attendance, 'Upcoming');
  await call(originalHost, progressPath(peer, target), { status: 404 });
  await call(originalHost, targetProgressPath, { status: 404 });
  await call(originalHost, `${sourcePath}?from=2026-02-30`, { status: 400 });
  await call(receivingHost, `${sourcePath}/export?format=csv`, { status: 404 });
  const { id: appealId } = await one(`INSERT INTO attendance_appeals
    (student_id, teacher_batch_id, teacher_id, attendance_type, appeal_date, excuse)
    VALUES ($1, $2, $3, 'time_in', $4, 'Private appeal reason') RETURNING id`, [student.id, source.batch, teacherProfile.id, yesterday]);
  const reviewPath = `/teacher/appeals/${appealId}/review`;
  await call(originalHost, reviewPath, { method: 'POST', body: { status: 'approved' } });
  await call(originalHost, reviewPath, { method: 'POST', body: { status: 'rejected' }, status: 409 });

  const sourceOverview = await call(originalHost, '/dashboard');
  assert.equal(sourceOverview.today, today);
  assert.deepEqual(sourceOverview.batches.map(({ id }) => id), [source.batch]);
  assert.deepEqual(sourceOverview.batches[0].days[yesterday], { scheduled: 1, completed: 1, checkedIn: 0, recorded: 1 });
  const hostOverview = await call(receivingHost, '/dashboard');
  assert.deepEqual(hostOverview.overview, { activeBatches: 1, activeStudents: 1,
    todayAttendance: { scheduled: 1, completed: 0, checkedIn: 1 } });
  await call(coordinator, '/dashboard', { status: 403 });

  await getStudentJourney(studentAccount.id);
  const submission = await one(`INSERT INTO student_requirement_submissions (student_id, user_id, status, progress)
    VALUES ($1, $2, 'Approved', 100) RETURNING id`, [student.id, studentAccount.id]);
  await one(`INSERT INTO student_requirement_statuses (submission_id, document_type_id, status)
    SELECT $1, id, 'APPROVED' FROM document_types WHERE COALESCE(is_active, true)`, [submission.id]);

  const attendanceHeaders = { Authorization: `Bearer ${generateAccessToken(studentAccount)}`, Cookie: cookie, 'X-CSRF-Token': csrf };
  async function submitAttendanceAppeal(date, batchId) {
    const form = new FormData();
    form.set('attendance_type', 'time_in');
    form.set('excuse', 'Unable to record Time In.');
    form.set('appeal_date', date);
    form.set('teacher_batch_id', batchId);
    const response = await fetch(`${base}/attendance/appeal`, { method: 'POST', headers: attendanceHeaders, body: form });
    return { status: response.status, body: await response.json() };
  }
  assert.equal((await submitAttendanceAppeal(nextDates[0], source.batch)).status, 400);
  assert.equal((await submitAttendanceAppeal(earlier, target.batch)).status, 400);
  const appealResults = await Promise.all([
    submitAttendanceAppeal(earlier, source.batch),
    submitAttendanceAppeal(earlier, source.batch),
  ]);
  assert.deepEqual(appealResults.map(({ status }) => status).sort(), [201, 409]);
  const createdAppeal = appealResults.find(({ status }) => status === 201).body.appeal;
  assert.equal(createdAppeal.appeal_date, earlier);
  assert.equal(createdAppeal.teacher_batch_id, source.batch);
  const deletion = await fetch(`${base}/attendance/appeals/${createdAppeal.id}`, { method: 'DELETE', headers: attendanceHeaders });
  assert.equal(deletion.status, 200);
  await deletion.json();

  const { confirmed_schedule: fullSchedule } = await one('SELECT confirmed_schedule FROM deployment_requests WHERE id = $1', [source.id]);
  await one('UPDATE deployment_requests SET confirmed_schedule = $2 WHERE id = $1',
    [source.id, { ...fullSchedule, dates: [earlier, yesterday] }]);
  const finishedWorkdays = (await call(studentAccount, '/me')).placement;
  assert.equal(finishedWorkdays.status, 'Completed');
  assert.equal(finishedWorkdays.can_request_reassignment, true);
  await one('UPDATE deployment_requests SET confirmed_schedule = $2 WHERE id = $1', [source.id, fullSchedule]);

  const body = { from_deployment_request_id: source.id, student_id: peer.id, verified_hours: 999, reason: 'Private student reason' };
  const { request } = await call(studentAccount, '/reassignments', { method: 'POST', body });
  const notice = await one(`SELECT action_url FROM notifications WHERE user_id = $1 AND entity_type = 'student_reassignment'
    AND entity_id = $2`, [coordinator.id, request.id]);
  assert.equal(notice.action_url, `/dashboard/coordinator/reassignments?request=${request.id}`);
  await call(studentAccount, '/reassignments', { method: 'POST', body, status: 409 });
  assert.equal((await call(outside, '/reassignments')).requests.length, 0);
  assert.equal((await call(originalHost, '/reassignments')).requests.length, 0);
  const review = (actor, decision, status, data) => call(actor,
    `/${actor.role === 'teacher' ? 'reassignments' : 'reassignment'}/${request.id}`,
    { method: 'PUT', body: { decision, ...data }, status });
  await review(outside, 'select_destination', 403, { to_deployment_request_id: target.id });
  await review(coordinator, 'select_destination', 200, { to_deployment_request_id: target.id });
  const [receivingRequest] = (await call(receivingHost, '/reassignments')).requests;
  assert.equal((await call(teacher, `/reassignments?institution_id=${source.partner}`)).requests[0].id, request.id);
  assert.deepEqual((await call(teacher, `/reassignments?institution_id=${target.partner}`)).requests, []);
  assert.equal(receivingRequest.reason, null);
  await review(coordinator, 'approved', 409);
  await review(originalHost, 'confirm_destination', 403);
  assert.equal((await review(teacher, 'verify_hours')).verified_hours_at_source, 8);
  await review(receivingHost, 'confirm_destination');
  await one(`UPDATE deployment_requests SET confirmed_schedule = jsonb_set(confirmed_schedule, '{capacity}', '1') WHERE id = $1`, [target.id]);
  await review(coordinator, 'approved', 409);
  assert.equal((await call(studentAccount, '/me')).placement.deployment_id, source.id);
  await one(`UPDATE deployment_requests SET confirmed_schedule = jsonb_set(confirmed_schedule, '{capacity}', '2') WHERE id = $1`, [target.id]);
  assert.equal((await review(coordinator, 'approved')).remaining_hours, 72);
  const transferredPlacement = (await call(studentAccount, '/me')).placements
    .find(({ deployment_id }) => deployment_id === source.id);
  assert.equal(transferredPlacement.can_request_reassignment, false);

  const pre = { studentId: student.id, approved: 1, total: 1, complete: true };
  const initial = await getStudentJourney(studentAccount.id, pre);
  assert.deepEqual([initial.hours.required, initial.hours.credited, initial.hours.remaining], [80, 8, 72]);
  assert.equal(initial.hours.scheduled, 80);
  assert.equal(initial.days.find((day) => day.date === yesterday).documentation.status, 'Completed');
  assert.equal(initial.days.filter((day) => day.teacher_batch_id === target.batch).length, 9);
  const dailyMissions = await call(studentAccount, '/journey');
  assert.equal(dailyMissions.asOfDate, today);
  assert.deepEqual(dailyMissions.hours, initial.hours);
  assert.deepEqual(dailyMissions.expectedDocumentation, { completed: 1, total: 10 });
  const recordedWorkday = dailyMissions.days.find((day) => day.date === yesterday);
  assert.equal(recordedWorkday.attendance.creditedHours, 8);
  assert.equal(recordedWorkday.documentation.canSubmit, false);
  const [sourceEvaluation] = await listDeploymentAttendance(pool, { studentId: student.id, supervisorId: originalHost.id });
  assert.equal(sourceEvaluation.transferred, true);
  assert.equal(sourceEvaluation.attendance_days, 1);

  const adjust = (actor, newHours, status) => call(actor, `/${target.id}/adjust-hours`, {
    method: 'PUT', body: { student_id: student.id, new_hours: newHours, reason: 'Curriculum change' }, status,
  });
  await adjust(originalHost, 48, 404);
  await adjust(receivingHost, 48, 404);
  await adjust(coordinator, 48);
  await adjust(coordinator, 56);
  assert.deepEqual((await call(outside, '/hours-adjustments')).adjustments, []);
  const updated = await getStudentJourney(studentAccount.id, pre);
  assert.deepEqual([updated.hours.required, updated.hours.credited, updated.hours.remaining], [56, 8, 48]);
  const transferred = (await call(receivingHost, progressPath(student, target))).student;
  assert.deepEqual(transferred.hours, { credited: 8, required: 56, local: 0, remaining: 48 });
  assert.ok(!transferred.days.some(({ date }) => date === yesterday));
  const history = (await call(originalHost, progressPath(student, source))).student;
  assert.equal(history.transferred, true);
  assert.equal(history.hours.local, 8);
  assert.equal(history.days.find(({ date }) => date === yesterday).documentation, 'graded');
  await call(receivingHost, progressPath(student, source), { status: 404 });
  assert.equal(updated.days.filter((day) => day.teacher_batch_id === target.batch).length, 6);
  assert.deepEqual((await getStudentSchedules(peer.id))[0].attendance_dates.split(','), receivingDates);
  const updatedOverview = await call(receivingHost, '/dashboard');
  assert.deepEqual(updatedOverview.batches.map(({ id }) => id), [target.batch]);
  assert.equal(updatedOverview.batches[0].days[today].scheduled, 1);
  assert.equal(updatedOverview.batches[0].days[nextDates[5]].scheduled, 2);
  assert.equal(updatedOverview.batches[0].days[nextDates[6]].scheduled, 1);
  assert.equal((await call(originalHost, '/dashboard')).batches[0].days[yesterday].completed, 1);
  const sourceAttendance = await call(originalHost, `${sourcePath}?from=${yesterday}&to=${yesterday}`);
  assert.deepEqual(sourceAttendance.days, [2]);
  assert.equal(sourceAttendance.students[0].days[2].appeal_time_in.status, 'approved');
  const verificationPath = `${sourcePath}/${sourceAttendance.students[0].days[2].record_id}/verify`;
  const reportPath = `/teacher/batch/${source.batch}/report`;
  const reportLabel = async () => (await call(teacher, reportPath)).records
    .find(({ student_id, date }) => student_id === student.id && date === yesterday).attendance_label;
  assert.equal(await reportLabel(), 'Awaiting supervisor verification');
  await call(receivingHost, verificationPath, { method: 'PUT', status: 404 });
  const verification = await call(originalHost, verificationPath, { method: 'PUT' });
  assert.ok(verification.verified_at);
  assert.deepEqual(await call(originalHost, verificationPath, { method: 'PUT' }), verification);
  assert.equal(await reportLabel(), 'Present');
  for (const format of ['xlsx', 'csv']) {
    const result = await fetch(`${base}/attendance${reportPath}/export?format=${format}`, {
      headers: { Authorization: `Bearer ${generateAccessToken(teacher)}` },
    });
    assert.equal(result.status, 200);
    const book = format === 'xlsx' ? xlsx.read(Buffer.from(await result.arrayBuffer()))
      : xlsx.read(await result.text(), { type: 'string', raw: true });
    assert.equal(xlsx.utils.sheet_to_json(book.Sheets[book.SheetNames[0]])[0][yesterday], 'Present');
  }
  await call(receivingHost, `${reportPath}/export?format=csv`, { status: 403 });
  await one(`UPDATE student_attendance SET check_out_time = check_out_time + interval '1 minute'
    WHERE teacher_batch_id = $1 AND student_id = $2 AND date = $3`, [source.batch, student.id, yesterday]);
  assert.equal(await reportLabel(), 'Awaiting supervisor verification');

  async function fetchExport(actor, path) {
    const response = await fetch(`${base}/supervisor${path}`, {
      headers: { Authorization: `Bearer ${generateAccessToken(actor)}` },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    return response;
  }
  const csv = await fetchExport(originalHost, `${sourcePath}/export?format=csv&from=${yesterday}&to=${yesterday}`);
  assert.match(csv.headers.get('content-type'), /^text\/csv/);
  const csvText = await csv.text();
  const csvBook = xlsx.read(csvText, { type: 'string', raw: true });
  const [csvRow] = xlsx.utils.sheet_to_json(csvBook.Sheets[csvBook.SheetNames[0]]);
  assert.deepEqual([csvRow.Date, csvRow.Attendance, csvRow['Time In (PHT)']], [yesterday, 'Present', '08:00']);
  assert.equal(csvText.includes('Private appeal reason'), false);

  const excel = await fetchExport(receivingHost, `${targetPath}/export?format=xlsx`);
  assert.match(excel.headers.get('content-disposition'), /student-attendance-.*\.xlsx/);
  const workbook = xlsx.read(Buffer.from(await excel.arrayBuffer()), { type: 'buffer' });
  const rows = xlsx.utils.sheet_to_json(workbook.Sheets['Student Attendance']);
  assert.equal(rows.length, receivingDates.length + 6);
  assert.deepEqual(rows.filter((row) => row.Date === today).map((row) => row.Attendance), ['Checked in']);
  assert.equal(rows.filter((row) => row.Student === 'Transfer Student' && row.Date > nextDates[5]).length, 0);
  const progressExport = await fetchExport(receivingHost, `/students/progress/export?format=xlsx&batch_id=${target.batch}`);
  const progressBook = xlsx.read(Buffer.from(await progressExport.arrayBuffer()), { type: 'buffer' });
  const progressRows = xlsx.utils.sheet_to_json(progressBook.Sheets['Student Progress']);
  const transferredRow = progressRows.find((row) => row.Student === 'Transfer Student');
  assert.deepEqual([transferredRow['Credited hours'], transferredRow['Required hours'], transferredRow['Remaining hours']], [8, 56, 48]);
  await call(originalHost, `/students/progress/export?format=csv&batch_id=${target.batch}`, { status: 404 });
  const { rows: notices } = await pool.query(`SELECT user_id, count(*)::int AS count FROM notifications
    WHERE entity_type = 'student_hours_adjustment' AND user_id = ANY($1::int[]) GROUP BY user_id`,
  [[coordinator.id, teacher.id, receivingHost.id, studentAccount.id, peerAccount.id]]);
  assert.deepEqual(new Map(notices.map((row) => [row.user_id, row.count])),
    new Map([coordinator, teacher, receivingHost, studentAccount].map(({ id }) => [id, 2])));

  // Make up a missed shift after a placement ends without raising its curriculum target.
  const makeupAccount = await user('student', 'makeup');
  const makeupStudent = await one(`INSERT INTO students (user_id, first_name, last_name, track_strand)
    VALUES ($1, 'Makeup', 'Student', 'STEM') RETURNING id`, [makeupAccount.id]);
  const classmateAccount = await user('student', 'classmate');
  const classmate = await one(`INSERT INTO students (user_id, first_name, last_name, track_strand)
    VALUES ($1, 'Classmate', 'Student', 'STEM') RETURNING id`, [classmateAccount.id]);
  await enroll(source, makeupStudent);
  await enroll(source, classmate);
  await one(`UPDATE deployment_requests SET confirmed_schedule = confirmed_schedule || $2::jsonb WHERE id = $1`,
    [source.id, { end: yesterday, dates: [earlier, yesterday], required_hours: 16 }]);
  await one(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status)
    VALUES ($1, $2, $3, 'present'), ($1, $2, $4, 'absent')`, [makeupStudent.id, source.batch, earlier, yesterday]);
  await one(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status)
    VALUES ($1, $2, $3, 'present'), ($1, $2, $4, 'present')`, [classmate.id, source.batch, earlier, yesterday]);
  await call(coordinator, `/${source.id}/adjust-hours`, { method: 'PUT',
    body: { student_id: classmate.id, new_hours: 24, reason: 'Curriculum update' } });
  await one(`INSERT INTO student_daily_documentation (student_id, teacher_batch_id, date, day_number, status)
    VALUES ($1, $2, $3, 1, 'graded')`, [makeupStudent.id, source.batch, earlier]);
  const { holidays, blockedOnly } = await loadExcludedDates(source.batch, originalHost.id);
  const [makeupDate, otherMakeupDate] = nextDates.filter((date) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()) &&
    !holidays.has(date) && !blockedOnly.has(date));
  assert.ok(makeupDate);
  const makeupPath = '/makeup-workdays';
  const teacherView = await call(teacher, `${makeupPath}?batch_id=${source.batch}`);
  assert.deepEqual(teacherView.students.map(({ id, unscheduled_hours }) => [id, unscheduled_hours]), [[makeupStudent.id, 8]]);
  assert.deepEqual((await call(originalHost, `${makeupPath}?batch_id=${source.batch}`)).students, teacherView.students);
  const makeupPre = { studentId: makeupStudent.id, approved: 1, total: 1, complete: true };
  const missed = await getStudentJourney(makeupAccount.id, makeupPre);
  assert.deepEqual(missed.makeup, { missedHours: 8, scheduledHours: 0, unscheduledHours: 8, upcomingDays: [] });
  const draft = { teacher_batch_id: source.batch, student_id: makeupStudent.id, workdays: [makeupDate], reason: 'Missed shift' };
  await call(teacher, makeupPath, { method: 'POST', body: draft, status: 403 });
  await call(receivingHost, makeupPath, { method: 'POST', body: draft, status: 404 });
  await call(originalHost, makeupPath, { method: 'POST', body: { ...draft, student_id: classmate.id }, status: 409 });
  assert.deepEqual((await call(originalHost, makeupPath, { method: 'POST', body: draft })).workdays, [makeupDate]);
  const scopedMakeup = await call(teacher, `${makeupPath}?institution_id=${source.partner}`);
  assert.deepEqual(scopedMakeup.batches.map(({ id }) => id), [source.batch]);
  assert.deepEqual(scopedMakeup.workdays[0].workdays, [makeupDate]);
  assert.deepEqual((await call(teacher, `${makeupPath}?institution_id=${target.partner}`)).workdays, []);
  await call(teacher, `${makeupPath}?institution_id=${target.partner}&batch_id=${source.batch}`, { status: 404 });
  assert.deepEqual((await call(originalHost, `${makeupPath}?batch_id=${source.batch}`)).students, []);
  await call(originalHost, makeupPath, { method: 'POST', body: draft, status: 409 });
  const updatedTeacherView = await call(teacher, `${makeupPath}?batch_id=${source.batch}`);
  assert.ok(updatedTeacherView.workdays.some((entry) => entry.student_name === 'Makeup Student' && entry.workdays.includes(makeupDate)));
  assert.ok(await getBatchScheduleForDate(source.batch, makeupDate));
  assert.equal((await getStudentSchedules(classmate.id))[0].attendance_dates.includes(makeupDate), false);
  const scheduledJourney = await getStudentJourney(makeupAccount.id, makeupPre);
  assert.deepEqual([scheduledJourney.hours.required, scheduledJourney.hours.credited, scheduledJourney.hours.remaining], [16, 8, 8]);
  assert.deepEqual(scheduledJourney.makeup, { missedHours: 8, scheduledHours: 8, unscheduledHours: 0,
    upcomingDays: [{ date: makeupDate, hours: 8 }] });
  await assert.rejects(one(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status)
    VALUES ($1, $2, $3, 'present')`, [classmate.id, source.batch, makeupDate]), { code: '23514' });
  await one(`UPDATE student_attendance SET status = 'absent' WHERE student_id = $1 AND date = $2`, [classmate.id, yesterday]);
  assert.deepEqual((await call(originalHost, makeupPath, { method: 'POST', body: {
    ...draft, student_id: classmate.id, workdays: [otherMakeupDate],
  } })).workdays, [otherMakeupDate]);
  assert.deepEqual((await call(originalHost, `${makeupPath}?batch_id=${source.batch}`)).students, []);
  const makeupAttendance = await call(originalHost, `${sourcePath}?from=${makeupDate}&to=${makeupDate}`);
  assert.deepEqual(makeupAttendance.students.map(({ student_id }) => student_id), [makeupStudent.id]);
  const teacherReportPath = `/teacher/batch/${source.batch}/report`;
  const teacherMakeupReport = await call(teacher, teacherReportPath);
  assert.equal(teacherMakeupReport.today, today);
  assert.deepEqual(teacherMakeupReport.records.filter(({ date }) => date === makeupDate)
    .map(({ student_id, is_makeup, status }) => [student_id, is_makeup, status]), [[makeupStudent.id, true, null]]);
  await call(receivingHost, teacherReportPath, { status: 403 });

  // Advance the fixture's make-up date to today so a completed shift can be credited.
  await one(`UPDATE student_makeup_workdays SET workdays = ARRAY[$3::date]
    WHERE student_id = $1 AND teacher_batch_id = $2`, [makeupStudent.id, source.batch, today]);
  await one(`INSERT INTO student_attendance (student_id, teacher_batch_id, date, status)
    VALUES ($1, $2, $3, 'present')`, [makeupStudent.id, source.batch, today]);
  await one(`INSERT INTO student_daily_documentation (student_id, teacher_batch_id, date, day_number, status)
    VALUES ($1, $2, $3, 3, 'graded')`, [makeupStudent.id, source.batch, today]);
  const completed = await getStudentJourney(makeupAccount.id, makeupPre);
  assert.deepEqual([completed.hours.required, completed.hours.credited, completed.hours.remaining], [16, 16, 0]);
  assert.deepEqual(completed.makeup, { missedHours: 8, scheduledHours: 0, unscheduledHours: 0, upcomingDays: [] });
  assert.notEqual(completed.stages.post, 'locked');
  const finishedProgress = (await call(originalHost, progressPath(makeupStudent, source))).student;
  assert.deepEqual(finishedProgress.hours, { credited: 16, required: 16, local: 16, remaining: 0 });
  assert.deepEqual(finishedProgress.documentation, { completed: 2, total: 2 });
  assert.deepEqual(completed.expectedDocumentation, finishedProgress.documentation);
  assert.equal(finishedProgress.days.find(({ date }) => date === yesterday).attendance, 'Absent');
  assert.equal(finishedProgress.days.find(({ date }) => date === today).makeup, true);
  const partnerInfoPath = `/teacher-partner-institutions/${source.partner}`;
  const overview = await call(teacher, `${partnerInfoPath}/overview`);
  assert.equal(overview.present_count, 1);
  assert.equal(overview.documentation.find(({ student_id }) => student_id === makeupStudent.id).graded_count, 2);
  assert.deepEqual((await call(teacher, partnerInfoPath)).deployments[0].makeup_workdays, [today, otherMakeupDate].sort());
  await one(`INSERT INTO partner_institution_supervisor_history
    (institution_id, supervisor_user_id, supervisor_first_name, supervisor_last_name, supervisor_email)
    VALUES ($1, $2, 'Previous', 'Supervisor', $3)`, [source.partner, originalHost.id, originalHost.email]);
  const replacementPath = `/partner-institutions/${source.partner}/supervisors`;
  const replacementBody = { fullName: 'New Supervisor', email: `new-supervisor-${tag}@example.test` };
  await call(coordinator, replacementPath, { method: 'POST', status: 409, body: replacementBody });
  await one('UPDATE student_makeup_workdays SET workdays = ARRAY[$2::date] WHERE teacher_batch_id = $1', [source.batch, yesterday]);
  const { supervisor: replacement } = await call(coordinator, replacementPath, { method: 'POST', status: 201, body: replacementBody });
  assert.ok(replacement.id);
  const partnerInfo = await call(teacher, partnerInfoPath);
  assert.equal(partnerInfo.supervisors[0].id, originalHost.id);
  assert.deepEqual(partnerInfo.supervisor_history.map(({ name, end_reason }) => [name, end_reason]),
    [['New Supervisor', null], ['Previous Supervisor', 'replaced']]);
  const { rows: handoverNotices } = await pool.query(`SELECT user_id, action_url FROM notifications
    WHERE entity_type = 'partner_supervisor_assignment' AND action_url = $1`,
  [`/dashboard/teacher/partner-institutions?institution=${source.partner}`]);
  assert.deepEqual(handoverNotices.map(({ user_id }) => user_id), [teacher.id]);
});
