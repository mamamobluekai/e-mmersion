// Supervisor-facing views for assigned batches, students, and attendance.
const pool = require('../../db');
const { positiveId } = require('../../services/partnerDeploymentPolicy');
const { createNotification } = require('../../services/notification.service');
const { validateWindows } = require('../teacherControllers/attendanceSettings.controller');
const { getStudentSchedulesByStudent } = require('../teacherControllers/immersionSchedule.controller');
const { loadSupervisorAttendance, sendSupervisorAttendanceExport } = require('../../services/supervisorAttendance.service');
const { loadSupervisorProgress, sendSupervisorProgressExport } = require('../../services/supervisorProgress.service');

// "08:00" -> "8:00 AM" for notification text.
function formatWindowTime(value) {
  const [hour, minute] = String(value).split(':').map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour >= 12 ? 'PM' : 'AM'}`;
}

async function ensureSupervisorReportsTable(client = pool) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS supervisor_reports (
      id SERIAL PRIMARY KEY,
      supervisor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      batch_id INTEGER,
      batch_source VARCHAR(30) NOT NULL DEFAULT 'deployment',
      teacher_id INTEGER,
      category VARCHAR(80) NOT NULL,
      priority VARCHAR(20) NOT NULL DEFAULT 'normal',
      message TEXT NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'open',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_supervisor_reports_supervisor ON supervisor_reports(supervisor_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_supervisor_reports_student ON supervisor_reports(student_id)');
}

async function getSupervisorBatches(supervisorUserId) {
  const teacher = await pool.query(
    `SELECT tb.id AS request_id, tb.batch_label, NULL AS strand,
            dr.id AS partner_request_id, dr.confirmed_schedule, dr.coordinator_batch_id,
            cb.batch_number, c.school AS coordinator_school, dr.partner_institution_id, pi.name AS partner_name,
            c.first_name AS coordinator_first_name, c.last_name AS coordinator_last_name,
            c.employee_id AS coordinator_employee_id, c.department AS coordinator_department,
            c.designation AS coordinator_designation,
            cu.email AS coordinator_email, cu.phone AS coordinator_phone,
            t.first_name AS teacher_first_name, t.last_name AS teacher_last_name,
            t.employee_id AS teacher_employee_id, t.department AS teacher_department,
            t.designation AS teacher_designation, t.school AS teacher_school,
            tu.email AS teacher_email, tu.phone AS teacher_phone,
            'teacher' AS source
     FROM teacher_batches tb
     JOIN coordinators c ON c.id = tb.coordinator_id
     LEFT JOIN users cu ON cu.id = c.user_id
     LEFT JOIN teachers t ON t.id = tb.teacher_id
     LEFT JOIN users tu ON tu.id = t.user_id
     JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
     LEFT JOIN coordinator_deployment_batches cb ON cb.id = dr.coordinator_batch_id
     JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
     WHERE tb.supervisor_id = $1 AND dr.supervisor_id = $1 AND tb.archived_at IS NULL
     ORDER BY COALESCE(cb.created_at, tb.created_at) DESC, tb.id DESC`, [supervisorUserId]
  );
  return teacher.rows;
}

async function getSupervisorPartnerInstitutions(req, res) {
  const result = await pool.query(
    `SELECT DISTINCT ON (pi.id)
            pi.id, pi.name, pi.industry, pi.description, pi.address, pi.cover_photo_url,
            pi.is_active AND EXISTS (
              SELECT 1 FROM partner_institution_supervisor_history h
              WHERE h.institution_id = pi.id AND h.supervisor_user_id = $1 AND h.ended_at IS NULL
            ) AS can_edit_cover,
            MIN(dr.confirmed_schedule->>'start') AS deployment_start,
            MAX(dr.confirmed_schedule->>'end') AS deployment_end,
            COUNT(DISTINCT tb.id) AS batch_count
     FROM teacher_batches tb
     JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
     JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
     WHERE tb.supervisor_id = $1 AND dr.supervisor_id = $1 AND tb.archived_at IS NULL
     GROUP BY pi.id
     ORDER BY pi.id`,
    [req.user.id]
  );
  return res.json({ institutions: result.rows });
}

const studentFields = `s.id AS student_id, s.user_id, s.student_number,
  s.first_name, s.middle_name, s.last_name, s.suffix, s.gender, s.birthdate, s.age,
  s.contact_number, COALESCE(u.phone, s.contact_number) AS phone, u.status AS account_status,
  COALESCE(NULLIF(s.email, ''), u.email) AS email, s.home_address, s.grade_level, s.section,
  s.track_strand, s.track_strand AS strand, s.school, s.preferred_industry, s.preferred_company,
  s.career_goal, s.industry_reason, s.guardian_name, s.guardian_relationship, s.guardian_contact,
  s.guardian_email, s.guardian_address, s.emergency_contact, s.emergency_contact_number,
  s.academic_notes, s.photo_url,
  srs.status AS requirements_status,
  cert.certificate_number, cert.cloudinary_url AS certificate_url`;

async function getTeacherBatchStudents(requestId, supervisorUserId) {
  const result = await pool.query(
    `SELECT ${studentFields}, to_jsonb(tb)->>'partner_institution_id' IS NOT NULL AS partner_managed
     FROM teacher_batch_students tbs JOIN teacher_batches tb ON tb.id = tbs.teacher_batch_id
     JOIN students s ON s.id = tbs.student_id JOIN users u ON u.id = s.user_id
     JOIN student_requirement_submissions srs ON srs.user_id = u.id
       AND srs.immersion_period_id IS NOT DISTINCT FROM COALESCE(tb.immersion_period_id, u.immersion_period_id)
     LEFT JOIN LATERAL (
       SELECT certificate_number, cloudinary_url
       FROM certificates c
       WHERE c.student_id = s.id
       ORDER BY c.created_at DESC
       LIMIT 1
     ) cert ON true
     WHERE tbs.teacher_batch_id = $1 AND tb.supervisor_id = $2
       AND tb.archived_at IS NULL AND tbs.deployment_ended_on IS NULL
     ORDER BY s.last_name, s.first_name`,
    [requestId, supervisorUserId]
  );
  return result.rows.map((student) => {
    if (!student.partner_managed) return student;
    const { student_id, user_id, first_name, last_name, student_number, grade_level, section, track_strand,
      photo_url, requirements_status, certificate_number, certificate_url } = student;
    return { student_id, user_id, first_name, last_name, student_number, grade_level, section, track_strand,
      strand: track_strand, photo_url, requirements_status, certificate_number, certificate_url, partner_managed: true };
  });
}

async function getSupervisorPartnerInstitutionStudents(req, res) {
  const institutionId = Number(req.params.institutionId);
  if (!Number.isInteger(institutionId) || institutionId <= 0 || institutionId > 2147483647) {
    return res.status(400).json({ error: 'Invalid partner institution.' });
  }
  const result = await pool.query(
    `SELECT ${studentFields}, tb.id AS batch_id
     FROM teacher_batch_students tbs
     JOIN teacher_batches tb ON tb.id = tbs.teacher_batch_id
     JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
     JOIN students s ON s.id = tbs.student_id
     JOIN users u ON u.id = s.user_id
     JOIN student_requirement_submissions srs ON srs.user_id = u.id
       AND srs.immersion_period_id IS NOT DISTINCT FROM COALESCE(dr.immersion_period_id, tb.immersion_period_id, u.immersion_period_id)
     LEFT JOIN LATERAL (
       SELECT certificate_number, cloudinary_url
       FROM certificates c
       WHERE c.student_id = s.id
       ORDER BY c.created_at DESC
       LIMIT 1
     ) cert ON true
     WHERE dr.partner_institution_id = $1 AND tb.supervisor_id = $2 AND dr.supervisor_id = $2
       AND tb.archived_at IS NULL AND tbs.deployment_ended_on IS NULL
     ORDER BY s.last_name, s.first_name`,
    [institutionId, req.user.id]
  );
  return res.json({ students: result.rows });
}

async function respondWithProgress(req, res, batchId, studentId) {
  res.set('Cache-Control', 'private, no-store');
  try {
    res.json(await loadSupervisorProgress(req.user.id, { batchId, studentId }));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Supervisor student progress:', error);
    res.status(500).json({ error: 'Failed to load student progress.' });
  }
}

const getStudentProgress = (req, res) => respondWithProgress(req, res, req.query.batch_id, req.params.studentId);
const getBatchProgress = (req, res) => respondWithProgress(req, res, req.params.requestId);

async function loadSupervisorBatchesWithStudents(supervisorUserId) {
  const batches = await getSupervisorBatches(supervisorUserId);
  const enriched = [];
  for (const batch of batches) {
    const students = await getTeacherBatchStudents(batch.request_id, supervisorUserId);

      const userIds = students.map((s) => s.user_id);
      const docsResult = await pool.query(
        `SELECT sd.student_id, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE sd.status = 'Verified')::int AS verified
         FROM student_documents sd JOIN students s ON s.id = sd.student_id
         JOIN student_requirement_submissions submission ON submission.id = sd.submission_id
         JOIN users account ON account.id = s.user_id
         JOIN teacher_batches batch ON batch.id = $2
         WHERE s.user_id = ANY($1::int[])
           AND submission.immersion_period_id IS NOT DISTINCT FROM COALESCE(batch.immersion_period_id, account.immersion_period_id)
         GROUP BY sd.student_id`,
        [userIds, batch.request_id]
      );
      const docsByStudent = new Map(docsResult.rows.map((row) => [row.student_id, { total: Number(row.total), verified: Number(row.verified) }]));

      const attResult = await pool.query(
        `SELECT student_id, COUNT(DISTINCT date)::int AS days
         FROM student_attendance sa JOIN students s ON s.id = sa.student_id
         WHERE s.user_id = ANY($1::int[])
           AND sa.teacher_batch_id = $2 AND sa.check_in_time IS NOT NULL AND sa.check_out_time IS NOT NULL
         GROUP BY student_id`,
        [userIds, batch.request_id]
      );
      const attByStudent = new Map(attResult.rows.map((row) => [row.student_id, Number(row.days)]));

      // Summary rates for the list graph: requirements, attendance, documentation.
      // The same immersion days the detail modal uses, so the two always agree.
      // Form requirements are excluded because they have no file to verify, and
      // this rate is measured from verified uploads.
      const dtRes = await pool.query(
        `SELECT COUNT(*)::int AS total FROM document_types
          WHERE is_active IS NOT FALSE AND COALESCE(input_type, 'file') <> 'form'`
      );
      const requirementsTotal = Number(dtRes.rows[0]?.total || 0);

      const docDayRes = await pool.query(
        `SELECT sdd.student_id,
                COUNT(*) FILTER (WHERE sdd.status IN ('graded', 'reviewed'))::int AS done
         FROM student_daily_documentation sdd
         JOIN students s ON s.id = sdd.student_id
         WHERE s.user_id = ANY($1::int[]) AND sdd.teacher_batch_id = $2
         GROUP BY sdd.student_id`,
        [userIds, batch.request_id]
      );
      const docDaysByStudent = new Map(docDayRes.rows.map((row) => [row.student_id, Number(row.done)]));

      const summaries = new Map();
      const schedules = await getStudentSchedulesByStudent(students.map((student) => student.student_id));
      for (const s of students) {
        const schedule = schedules.get(s.student_id)?.find((row) => row.teacher_batch_id === batch.request_id);
        const totalDays = schedule?.attendance_dates.split(',').filter(Boolean).length || 0;
        const hoursRate = schedule?.makeup_dates.length && Number(schedule.required_target) > 0
          ? Math.floor(100 * Math.min(1, schedule.period_earned_hours / Number(schedule.required_target))) : null;
        const present = attByStudent.get(s.student_id) || 0;
        const docsDone = docDaysByStudent.get(s.student_id) || 0;
        const pct = (done) => (totalDays ? Math.round((Math.min(done, totalDays) / totalDays) * 100) : 0);
        summaries.set(s.student_id, {
          requirements_rate: requirementsTotal
            ? Math.round((Math.min(docsByStudent.get(s.student_id)?.verified || 0, requirementsTotal) / requirementsTotal) * 100)
            : 0,
          requirements_total: requirementsTotal,
          attendance_rate: hoursRate ?? pct(present),
          attendance_total: totalDays,
          documentation_rate: pct(docsDone),
          documentation_total: totalDays,
        });
      }

      const enrichedStudents = students.map((s) => {
        const docs = docsByStudent.get(s.student_id) || { total: 0, verified: 0 };
        const attendanceDays = attByStudent.get(s.student_id) || 0;
        const completed = s.partner_managed
          ? Number(summaries.get(s.student_id)?.attendance_total) > 0 && summaries.get(s.student_id)?.attendance_rate === 100
          : s.requirements_status === 'Approved' && docs.total > 0 && docs.verified === docs.total && attendanceDays >= 10;
        return {
          ...s,
          attendance_days: attendanceDays,
          total_documents: docs.total,
          verified_documents: docs.verified,
          completed,
          ...(summaries.get(s.student_id) || {}),
        };
      });

      enriched.push({ ...batch, students: enrichedStudents });
  }
  return enriched;
}

const getSupervisorBatchStudents = async (req, res) => {
  try {
    if (req.query.include_students === 'false') {
      const batches = await getSupervisorBatches(req.user.id);
      return res.json({ batches: batches.map(({ request_id, batch_label, source, partner_request_id, confirmed_schedule,
        coordinator_batch_id, batch_number, coordinator_school, partner_institution_id, partner_name }) => ({
        request_id, batch_label, source, partner_request_id, confirmed_schedule, coordinator_batch_id, batch_number,
        coordinator_school, partner_institution_id, partner_name,
      })) });
    }
    const batches = await loadSupervisorBatchesWithStudents(req.user.id);
    res.json({ batches });
  } catch (err) {
    console.error('getSupervisorBatchStudents error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

async function exportStudentProgress(req, res) {
  const format = req.query.format ?? 'xlsx';
  if (!['xlsx', 'csv'].includes(format)) {
    return res.status(400).json({ error: 'Choose Excel or CSV as the export format.' });
  }
  res.set('Cache-Control', 'private, no-store');
  try {
    const batchIds = req.query.batch_id === undefined
      ? (await getSupervisorBatches(req.user.id)).map(({ request_id }) => request_id)
      : [req.query.batch_id];
    const batches = [];
    for (const batchId of batchIds) batches.push(await loadSupervisorProgress(req.user.id, { batchId }));
    return sendSupervisorProgressExport(res, batches, format);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('Supervisor student progress export:', err);
    return res.status(500).json({ error: 'Unable to export the student progress report.' });
  }
}

async function getBatchAttendance(req, res) {
  return respondWithBatchAttendance(req, res);
}

async function verifyBatchAttendance(req, res) {
  try {
    const batchId = positiveId(req.params.requestId);
    const recordId = positiveId(req.params.recordId);
    const { rows: [record] } = await pool.query(`
      UPDATE student_attendance sa SET
        supervisor_verified_by = COALESCE(sa.supervisor_verified_by, $1),
        supervisor_verified_at = COALESCE(sa.supervisor_verified_at, now())
      FROM deployment_requests dr JOIN teacher_batches tb ON tb.id = dr.teacher_batch_id
      WHERE sa.id = $2 AND sa.teacher_batch_id = $3 AND tb.id = $3
        AND tb.supervisor_id = $1 AND dr.supervisor_id = $1 AND tb.archived_at IS NULL
        AND dr.workflow_version = 2 AND dr.status = 'approved'
        AND sa.date <= (now() AT TIME ZONE 'Asia/Manila')::date
        AND EXISTS (SELECT 1 FROM teacher_batch_students member
          WHERE member.teacher_batch_id = tb.id AND member.student_id = sa.student_id
            AND (member.deployment_started_on IS NULL OR sa.date >= member.deployment_started_on)
            AND (member.deployment_ended_on IS NULL OR sa.date < member.deployment_ended_on))
        AND ((dr.confirmed_schedule->'dates') ? sa.date::text OR sa.date = ANY(scheduled_makeup_dates(tb.id, sa.student_id)))
        AND sa.status NOT IN ('absent', 'excused')
        AND (sa.status = 'present' OR sa.check_out_time > sa.check_in_time
          OR EXISTS (SELECT 1 FROM attendance_appeals a WHERE a.id IN (sa.appeal_time_in_id, sa.appeal_time_out_id)
            AND a.status = 'approved'))
      RETURNING sa.supervisor_verified_at AS verified_at`, [req.user.id, recordId, batchId]);
    if (!record) return res.status(404).json({ error: 'No completed attendance record is available to verify in this deployment.' });
    return res.json(record);
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    console.error('verifyBatchAttendance:', error);
    return res.status(500).json({ error: 'Could not verify attendance.' });
  }
}

async function exportBatchAttendance(req, res) {
  const format = req.query.format ?? 'xlsx';
  if (!['xlsx', 'csv'].includes(format)) {
    return res.status(400).json({ error: 'Choose Excel or CSV as the export format.' });
  }
  return respondWithBatchAttendance(req, res, format);
}

async function respondWithBatchAttendance(req, res, format) {
  res.set('Cache-Control', 'private, no-store');
  try {
    const attendance = await loadSupervisorAttendance(req.user.id, req.params.requestId, req.query);
    return format ? sendSupervisorAttendanceExport(res, attendance, format) : res.json(attendance);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('Supervisor batch attendance:', err);
    return res.status(500).json({ error: 'Unable to load the attendance report.' });
  }
}

const createReportConcern = async (req, res) => {
  try {
    const supervisorUserId = req.user.id;
    const studentId = Number(req.body.student_id);
    const institutionId = req.body.partner_institution_id == null ? null : Number(req.body.partner_institution_id);
    const batchId = req.body.batch_id == null ? null : Number(req.body.batch_id);
    const category = String(req.body.category || '').trim();
    const priority = String(req.body.priority || 'normal').trim().toLowerCase();
    const message = String(req.body.message || '').trim();
    const validId = (id) => Number.isInteger(id) && id > 0 && id <= 2147483647;

    if (!validId(studentId) || (institutionId === null && batchId === null) ||
        (institutionId !== null && !validId(institutionId)) || (batchId !== null && !validId(batchId)) ||
        !category || category.length > 80 || !message) {
      return res.status(400).json({ error: 'Select a partner institution and student, and enter a category and report details.' });
    }

    await ensureSupervisorReportsTable();
    const { rows: [created] } = await pool.query(`WITH assigned AS (
      SELECT tb.id AS batch_id, teacher.id AS teacher_id, teacher.user_id AS teacher_user_id,
        pi.id AS partner_institution_id, pi.name AS partner_institution_name
      FROM teacher_batches tb
      JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
      JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
      JOIN teacher_batch_students member ON member.teacher_batch_id = tb.id
      JOIN teachers teacher ON teacher.id = tb.teacher_id
      CROSS JOIN (SELECT to_char(now() AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD') AS today) calendar
      WHERE tb.supervisor_id = $1 AND dr.supervisor_id = $1 AND member.student_id = $2
        AND ($3::int IS NULL OR pi.id = $3) AND ($4::int IS NULL OR tb.id = $4)
        AND tb.archived_at IS NULL AND member.deployment_ended_on IS NULL
      ORDER BY CASE WHEN calendar.today BETWEEN
        COALESCE(member.deployment_started_on::text, dr.confirmed_schedule->>'start')
        AND dr.confirmed_schedule->>'end' THEN 0
        WHEN calendar.today < COALESCE(member.deployment_started_on::text, dr.confirmed_schedule->>'start') THEN 1
        ELSE 2 END,
        CASE WHEN calendar.today < COALESCE(member.deployment_started_on::text, dr.confirmed_schedule->>'start')
          THEN COALESCE(member.deployment_started_on::text, dr.confirmed_schedule->>'start') END,
        tb.id DESC
      LIMIT 1
    ), report AS (
      INSERT INTO supervisor_reports (supervisor_id, student_id, batch_id, batch_source, teacher_id, category, priority, message)
      SELECT $1, $2, batch_id, 'teacher', teacher_id, $5, $6, $7 FROM assigned
      RETURNING *
    )
    SELECT report.*, assigned.teacher_user_id, assigned.partner_institution_id, assigned.partner_institution_name
    FROM report JOIN assigned ON assigned.batch_id = report.batch_id`,
    [supervisorUserId, studentId, institutionId, batchId, category,
      ['low', 'normal', 'high', 'urgent'].includes(priority) ? priority : 'normal', message]);

    if (!created) return res.status(404).json({ error: 'This student has no deployment with an assigned teacher at the selected institution.' });
    const { teacher_user_id: teacherUserId, ...report } = created;

    res.status(201).json({ message: 'Report submitted.', report });
    void createNotification({
      userId: teacherUserId,
      title: 'New report or concern from supervisor',
      message: `A ${report.priority} priority ${report.category} report was submitted for a student at ${report.partner_institution_name}.`,
      type: 'report',
      category: 'reports',
      priority: report.priority,
      actionUrl: `/dashboard/teacher/reports-concerns?institution=${report.partner_institution_id}`,
      relatedUserId: supervisorUserId,
      entityType: 'supervisor_report',
      entityId: report.id,
      eventKey: `supervisor-report:${report.id}:created`,
    }).catch((err) => console.error('Teacher report-concern notification failed:', err.message));
  } catch (err) {
    console.error('createReportConcern error:', err);
    res.status(500).json({ error: 'Failed to submit report.' });
  }
};

const reportInstitutionJoins = `
  LEFT JOIN teacher_batches tb ON r.batch_source = 'teacher' AND tb.id = r.batch_id
  LEFT JOIN deployment_requests placement ON placement.teacher_batch_id = tb.id AND placement.workflow_version = 2
  LEFT JOIN retired_deployment_requests dr ON r.batch_source = 'deployment' AND dr.original_request_id = r.batch_id
  LEFT JOIN partner_institutions pi ON pi.id = COALESCE(placement.partner_institution_id, tb.partner_institution_id,
    (dr.snapshot->'request'->>'partner_institution_id')::int)
`;

const getReportsConcerns = async (req, res) => {
  try {
    await ensureSupervisorReportsTable();

    const result = await pool.query(
      `SELECT r.*, s.first_name, s.last_name, s.student_number, s.grade_level, s.track_strand,
              pi.id AS partner_institution_id, pi.name AS partner_institution_name,
              COALESCE(tb.batch_label, dr.snapshot->'request'->>'batch_label', 'Deployment') AS batch_label
       FROM supervisor_reports r
       JOIN students s ON s.id = r.student_id
       ${reportInstitutionJoins}
       WHERE r.supervisor_id = $1
       ORDER BY r.created_at DESC`,
      [req.user.id]
    );

    res.json({ reports: result.rows });
  } catch (err) {
    console.error('getReportsConcerns error:', err);
    res.status(500).json({ error: 'Failed to load reports.' });
  }
};

// The supervisor owns the reports they filed, so they can withdraw one.
// Scoped by supervisor_id so nobody can delete someone else's report.
const deleteReportConcern = async (req, res) => {
  try {
    await ensureSupervisorReportsTable();

    const reportId = Number(req.params.id);
    if (!Number.isInteger(reportId)) {
      return res.status(400).json({ error: 'Invalid report id.' });
    }

    const result = await pool.query(
      'DELETE FROM supervisor_reports WHERE id = $1 AND supervisor_id = $2 RETURNING id',
      [reportId, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: 'Report not found.' });
    }

    res.json({ success: true });
  } catch (err) {
    console.error('deleteReportConcern error:', err);
    res.status(500).json({ error: 'Failed to delete report.' });
  }
};

const getTeacherReportsConcerns = async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    await ensureSupervisorReportsTable();

    const teacherUserId = req.user.id;

    const teacherRow = await pool.query(
      "SELECT id FROM teachers WHERE user_id = $1",
      [teacherUserId]
    );
    if (!teacherRow.rows.length) {
      return res.status(400).json({ error: 'Teacher profile not found.' });
    }
    const teacherId = teacherRow.rows[0].id;

    const result = await pool.query(
      `SELECT r.*, s.first_name, s.last_name, s.student_number, s.grade_level, s.track_strand,
              pi.id AS partner_institution_id, pi.name AS partner_institution_name,
              COALESCE(tb.batch_label, dr.snapshot->'request'->>'batch_label', 'Deployment') AS batch_label,
              tb.id AS teacher_batch_id,
              sup.first_name AS supervisor_first_name, sup.last_name AS supervisor_last_name,
              sup.company_name AS supervisor_company
       FROM supervisor_reports r
       JOIN students s ON s.id = r.student_id
       ${reportInstitutionJoins}
       LEFT JOIN supervisors sup ON sup.user_id = r.supervisor_id
       WHERE r.teacher_id = $1
       ORDER BY r.created_at DESC`,
      [teacherId]
    );

    res.json({ reports: result.rows });
  } catch (err) {
    console.error('getTeacherReportsConcerns error:', err);
    res.status(500).json({ error: 'Failed to load reports.' });
  }
};

const confirmReportConcern = async (req, res) => {
  try {
    const reportId = positiveId(req.params.reportId);
    await ensureSupervisorReportsTable();

    const teacherUserId = req.user.id;
    const teacherRow = await pool.query(
      "SELECT id FROM teachers WHERE user_id = $1",
      [teacherUserId]
    );
    if (!teacherRow.rows.length) {
      return res.status(400).json({ error: 'Teacher profile not found.' });
    }
    const teacherId = teacherRow.rows[0].id;

    const { rows: [report] } = await pool.query(
      `UPDATE supervisor_reports
       SET status = 'resolved', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND teacher_id = $2 AND status = 'open'
       RETURNING *`,
      [reportId, teacherId]
    );
    if (!report) {
      const { rows: [existing] } = await pool.query('SELECT * FROM supervisor_reports WHERE id = $1 AND teacher_id = $2', [reportId, teacherId]);
      if (!existing) return res.status(404).json({ error: 'Report or concern not found.' });
      if (['resolved', 'confirmed'].includes(existing.status)) return res.json({ message: 'Report already confirmed.', report: existing });
      return res.status(409).json({ error: 'This report is no longer open.' });
    }

    res.json({ message: 'Report confirmed.', report });

    // Notify the supervisor that the teacher confirmed the report/concern.
    if (report.supervisor_id) {
      void createNotification({
        userId: report.supervisor_id,
        title: 'Report confirmed by teacher',
        message: `A ${report.priority || 'normal'} priority ${report.category} report was confirmed by the teacher.`,
        type: 'report',
        category: 'reports',
        priority: report.priority || 'normal',
        actionUrl: '/dashboard/supervisor/reports-concerns',
        relatedUserId: teacherUserId,
        entityType: 'supervisor_report',
        entityId: reportId,
        eventKey: `supervisor-report:${reportId}:confirmed`,
      }).catch((err) => console.error('Supervisor confirm notification failed:', err.message));
    }
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error('confirmReportConcern error:', err);
    res.status(500).json({ error: 'Failed to confirm report.' });
  }
};

module.exports = {
  getSupervisorBatchStudents,
  getSupervisorPartnerInstitutions,
  getSupervisorPartnerInstitutionStudents,
  getStudentProgress,
  getBatchProgress,
  getBatchAttendance,
  verifyBatchAttendance,
  exportBatchAttendance,
  exportStudentProgress,
  createReportConcern,
  getReportsConcerns,
  deleteReportConcern,
  getTeacherReportsConcerns,
  confirmReportConcern,
  updateBatchAttendanceWindows,
};

// PUT /api/supervisor/batches/:requestId/attendance-windows
// The supervisor may adjust only the daily Time In / Time Out windows for an
// approved deployment. Total/creditable hours stay owned by the coordinator.
// The change is written to both the live attendance_config (what actually gates
// student check-ins) and the deployment's confirmed_schedule.windows (what the
// schedule page renders), then the coordinator and supervisor are notified.
async function updateBatchAttendanceWindows(req, res) {
  const supervisorUserId = req.user.id;
  const requestId = Number(req.params.requestId);
  const { time_in_open, time_in_close, time_out_open, time_out_close } = req.body || {};
  const windows = { time_in_open, time_in_close, time_out_open, time_out_close };

  if (!Number.isInteger(requestId) || requestId <= 0) {
    return res.status(400).json({ error: 'A valid deployment is required.' });
  }
  if (Object.values(windows).some((value) => typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value))) {
    return res.status(400).json({ error: 'All four attendance window times are required (HH:MM).' });
  }

  const invalid = validateWindows(windows);
  if (invalid) return res.status(400).json({ error: invalid });

  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: [deployment] } = await client.query(
        `SELECT dr.id AS deployment_id, dr.coordinator_id, dr.supervisor_id
           FROM teacher_batches tb
           JOIN deployment_requests dr
             ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
          WHERE tb.id = $1 AND tb.supervisor_id = $2 AND dr.supervisor_id = $2 AND tb.archived_at IS NULL
          FOR UPDATE OF dr`,
        [requestId, supervisorUserId]
      );
      if (!deployment) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Deployment not found.' });
      }

      await client.query(
        `INSERT INTO attendance_config
           (teacher_batch_id, time_in_open, time_in_close, time_out_open, time_out_close)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (teacher_batch_id) DO UPDATE SET
           time_in_open = EXCLUDED.time_in_open,
           time_in_close = EXCLUDED.time_in_close,
           time_out_open = EXCLUDED.time_out_open,
           time_out_close = EXCLUDED.time_out_close,
           updated_at = CURRENT_TIMESTAMP`,
        [requestId, time_in_open, time_in_close, time_out_open, time_out_close]
      );

      await client.query(
        `UPDATE deployment_requests SET confirmed_schedule = jsonb_set(COALESCE(confirmed_schedule, '{}'::jsonb), '{windows}', $2::jsonb)
         WHERE id = $1`, [deployment.deployment_id, JSON.stringify(windows)]
      );

      await client.query('COMMIT');

      const recipients = [...new Set([deployment.coordinator_id, deployment.supervisor_id].filter(Boolean))];
      const message = `Attendance hours updated — Time in ${formatWindowTime(time_in_open)} – ${formatWindowTime(time_in_close)}, Time out ${formatWindowTime(time_out_open)} – ${formatWindowTime(time_out_close)}.`;
      void Promise.all(recipients.map((userId) =>
        createNotification({
          userId,
          title: 'Attendance hours updated',
          message,
          type: 'attendance',
          category: 'attendance',
          priority: 'high',
          actionUrl: userId === supervisorUserId
            ? '/dashboard/supervisor/attendance-schedule'
            : '/dashboard/coordinator/batches',
          entityType: 'teacher_batch',
          entityId: requestId,
          eventKey: `attendance-windows:${requestId}:${Date.now()}`,
        }).catch((err) => console.error('Attendance windows notification:', err.message))
      ));

      return res.json({ windows });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('updateBatchAttendanceWindows error:', err);
    return res.status(500).json({ error: 'Server error.' });
  }
}
