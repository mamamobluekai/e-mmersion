// Period archive service: snapshot a completed immersion period and delete
// its associated data from the live tables. All work is done in a single
// transaction so the live data and archive snapshot stay consistent.
const pool = require('../db');
const { getPeriodMetricsForArchive } = require('./adminOverview.service');
const { nowInManilaDateOnly, computePeriodStatus } = require('../utils/manilaDate');

function safeJSON(value) {
  return value == null ? null : JSON.stringify(value);
}

async function loadPeriod(periodId, client) {
  const db = client || pool;
  const r = await db.query(
    `SELECT id, period_name, academic_year, semester, start_date, end_date, status
     FROM immersion_periods WHERE id = $1` + (client ? ' FOR UPDATE' : ''),
    [periodId]
  );
  return r.rows[0] || null;
}

async function loadUsersForPeriod(periodId, role, client) {
  const db = client || pool;
  const r = await db.query(
    `SELECT DISTINCT u.id, u.email, u.role, u.status, u.phone, u.immersion_period_id, u.created_at, u.updated_at,
            s.id AS student_pk, s.student_number, s.first_name, s.middle_name, s.last_name,
            s.suffix, s.gender, s.birthdate, s.age, s.contact_number, s.email AS student_email,
            s.home_address, s.grade_level, s.section, s.track_strand, s.school,
            s.preferred_industry, s.preferred_company, s.career_goal, s.industry_reason,
            s.preferred_partner_institution_id, preference.name AS preferred_partner_name,
            s.guardian_name, s.guardian_relationship, s.guardian_contact, s.guardian_email,
            s.guardian_address, s.emergency_contact, s.emergency_contact_number,
            s.academic_notes, s.photo_url,
            t.id AS teacher_pk, t.first_name AS t_first_name, t.last_name AS t_last_name,
            t.employee_id AS t_employee_id, t.department AS t_department,
            t.designation AS t_designation, t.school AS t_school,
            sup.id AS supervisor_pk, sup.first_name AS sup_first_name, sup.last_name AS sup_last_name,
            sup.employee_id AS sup_employee_id, sup.company_name, sup.designation AS sup_designation,
            sup.department AS sup_department, sup.company_address,
            c.id AS coordinator_pk, c.first_name AS c_first_name, c.last_name AS c_last_name,
            c.employee_id AS c_employee_id, c.department AS c_department,
            c.designation AS c_designation, c.school AS c_school
     FROM users u
     LEFT JOIN students s ON s.user_id = u.id AND u.role = 'student'
     LEFT JOIN partner_institutions preference ON preference.id = s.preferred_partner_institution_id
     LEFT JOIN teachers t ON t.user_id = u.id AND u.role = 'teacher'
     LEFT JOIN supervisors sup ON sup.user_id = u.id AND u.role = 'supervisor'
     LEFT JOIN coordinators c ON c.user_id = u.id AND u.role = 'coordinator'
     LEFT JOIN teacher_batches tb
       ON tb.immersion_period_id = $1
      AND (
            (u.role = 'teacher' AND tb.teacher_id = t.id) OR
            (u.role = 'supervisor' AND tb.supervisor_id = u.id) OR
            (u.role = 'coordinator' AND tb.coordinator_id = c.id)
          )
     WHERE u.role = $2
       AND (
         u.immersion_period_id = $1
         OR (u.role = 'teacher' AND tb.id IS NOT NULL)
         OR (u.role = 'supervisor' AND tb.id IS NOT NULL)
         OR (u.role = 'coordinator' AND tb.id IS NOT NULL)
         OR (u.role = 'student' AND EXISTS (
           SELECT 1 FROM teacher_batch_students member
           JOIN teacher_batches batch ON batch.id = member.teacher_batch_id
           WHERE member.student_id = s.id AND batch.immersion_period_id = $1
         ))
       )`,
    [periodId, role]
  );
  return r.rows;
}

async function loadBatchesForPeriod(periodId, client) {
  const db = client || pool;
  const r = await db.query(
    `SELECT tb.id, tb.batch_label, tb.max_students, tb.created_at,
            t.user_id AS teacher_user_id, t.first_name AS t_first, t.last_name AS t_last,
            sup.user_id AS supervisor_user_id, sup.first_name AS sup_first, sup.last_name AS sup_last,
            c.user_id AS coordinator_user_id, c.first_name AS c_first, c.last_name AS c_last
     FROM teacher_batches tb
     LEFT JOIN teachers t ON t.id = tb.teacher_id
     LEFT JOIN coordinators c ON c.id = tb.coordinator_id
     LEFT JOIN supervisors sup ON sup.user_id = tb.supervisor_id
     WHERE tb.immersion_period_id = $1`,
    [periodId]
  );
  return r.rows;
}

function profileFor(role, row) {
  if (role === 'student') {
    return {
      student_pk: row.student_pk,
      student_number: row.student_number,
      first_name: row.first_name,
      middle_name: row.middle_name,
      last_name: row.last_name,
      suffix: row.suffix,
      gender: row.gender,
      birthdate: row.birthdate,
      age: row.age,
      contact_number: row.contact_number,
      email: row.student_email,
      home_address: row.home_address,
      grade_level: row.grade_level,
      section: row.section,
      track_strand: row.track_strand,
      school: row.school,
      preferred_industry: row.preferred_industry,
      preferred_company: row.preferred_company,
      preferred_partner_institution_id: row.preferred_partner_institution_id,
      preferred_partner_name: row.preferred_partner_name,
      career_goal: row.career_goal,
      industry_reason: row.industry_reason,
      guardian_name: row.guardian_name,
      guardian_relationship: row.guardian_relationship,
      guardian_contact: row.guardian_contact,
      guardian_email: row.guardian_email,
      guardian_address: row.guardian_address,
      emergency_contact: row.emergency_contact,
      emergency_contact_number: row.emergency_contact_number,
      academic_notes: row.academic_notes,
      photo_url: row.photo_url,
    };
  }
  if (role === 'teacher') {
    return {
      teacher_pk: row.teacher_pk,
      first_name: row.t_first_name,
      last_name: row.t_last_name,
      employee_id: row.t_employee_id,
      department: row.t_department,
      designation: row.t_designation,
      school: row.t_school,
    };
  }
  if (role === 'supervisor') {
    return {
      supervisor_pk: row.supervisor_pk,
      first_name: row.sup_first_name,
      last_name: row.sup_last_name,
      employee_id: row.sup_employee_id,
      company_name: row.company_name,
      designation: row.sup_designation,
      department: row.sup_department,
      company_address: row.company_address,
    };
  }
  if (role === 'coordinator') {
    return {
      coordinator_pk: row.coordinator_pk,
      first_name: row.c_first_name,
      last_name: row.c_last_name,
      employee_id: row.c_employee_id,
      department: row.c_department,
      designation: row.c_designation,
      school: row.c_school,
    };
  }
  return {};
}

async function getArchivePlan(period, db) {
  const periodId = period.id;
  const existing = await db.query(
    'SELECT id, archived_at FROM archive_periods WHERE immersion_period_id = $1', [periodId],
  );
  const alreadyArchived = existing.rows[0] || null;
  const students = await loadUsersForPeriod(periodId, 'student', db);
  const teachers = await loadUsersForPeriod(periodId, 'teacher', db);
  const supervisors = await loadUsersForPeriod(periodId, 'supervisor', db);
  const coordinators = await loadUsersForPeriod(periodId, 'coordinator', db);
  const batches = await loadBatchesForPeriod(periodId, db);
  const today = nowInManilaDateOnly();

  // Student accounts are removed only if the account belongs to this period and
  // the student has no batch or request outside the archive. Staff accounts stay available.
  const candidates = students.filter((student) => student.immersion_period_id === periodId && student.student_pk);
  if (db !== pool && candidates.length) {
    await db.query('SELECT id FROM users WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [candidates.map(({ id }) => id)]);
    await db.query('SELECT id FROM students WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [candidates.map(({ student_pk }) => student_pk)]);
  }
  const { rows: shared } = await db.query(`
    SELECT s.id
    FROM students s
    WHERE s.id = ANY($2::int[])
      AND (
        EXISTS (
          SELECT 1 FROM teacher_batches b
          WHERE b.immersion_period_id IS DISTINCT FROM $1 AND (
            EXISTS (SELECT 1 FROM teacher_batch_students m WHERE m.teacher_batch_id = b.id AND m.student_id = s.id)
            OR EXISTS (SELECT 1 FROM student_attendance a WHERE a.teacher_batch_id = b.id AND a.student_id = s.id)
            OR EXISTS (SELECT 1 FROM student_daily_documentation d WHERE d.teacher_batch_id = b.id AND d.student_id = s.id)
            OR EXISTS (SELECT 1 FROM student_evaluations e WHERE e.batch_id = b.id AND e.student_id = s.id)
          )
        ) OR EXISTS (
          SELECT 1 FROM deployment_requests dr JOIN users cu ON cu.id = dr.coordinator_id
          WHERE dr.immersion_period_id IS DISTINCT FROM $1
            AND (dr.workflow_version <> 1 OR cu.immersion_period_id IS DISTINCT FROM $1)
            AND (
              EXISTS (SELECT 1 FROM deployment_request_students drs
                      WHERE drs.deployment_request_id = dr.id AND drs.student_id = s.user_id)
              OR EXISTS (SELECT 1 FROM partner_student_assignments psa
                         WHERE psa.deployment_request_id = dr.id AND psa.student_id = s.id)
            )
        )
      )`, [periodId, candidates.map(({ student_pk }) => student_pk)]);
  const sharedIds = new Set(shared.map(({ id }) => id));
  const removableStudents = candidates.filter(({ student_pk }) => !sharedIds.has(student_pk));

  let blocker = null;
  if (alreadyArchived) {
    blocker = 'This period has already been archived.';
  } else if (period.start_date > period.end_date || period.end_date >= today) {
    blocker = 'Only periods with a valid date range that have ended can be archived.';
  } else {
    const { rows } = await db.query(`
      SELECT 1 FROM deployment_requests WHERE workflow_version = 2 AND immersion_period_id = $1
        AND status IN ('draft', 'pending', 'approved', 'ongoing', 'changes_requested', 'pending_coordinator_agreement')
        AND (NULLIF(confirmed_schedule->>'end', '') IS NULL OR confirmed_schedule->>'end' >= $2)
      LIMIT 1`, [periodId, today]);
    if (rows.length) blocker = 'Resolve open partner deployments before archiving this period.';
  }

  return { students, teachers, supervisors, coordinators, batches, removableStudents, blocker, alreadyArchived, today };
}

async function archivePeriod(periodId, archivedBy) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const period = await loadPeriod(periodId, client);
    if (!period) {
      throw new Error('Immersion period not found.');
    }

    const { students, teachers, supervisors, coordinators, batches, removableStudents, blocker, today } =
      await getArchivePlan(period, client);
    if (blocker) throw Object.assign(new Error(blocker), { status: 409 });

    const studentPks = removableStudents.map(({ student_pk }) => student_pk);
    const allUserIds = removableStudents.map(({ id }) => id);
    const batchIds = batches.map(({ id }) => id);

    const overviewMetrics = await getPeriodMetricsForArchive(client, periodId, today);
    const archiveRes = await client.query(
      `INSERT INTO archive_periods
        (immersion_period_id, period_name, academic_year, semester, start_date, end_date,
         student_count, teacher_count, supervisor_count, coordinator_count, batch_count,
         attendance_record_count, archived_by, overview_metrics)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING id`,
      [
        period.id, period.period_name, period.academic_year, period.semester,
        period.start_date, period.end_date,
        students.length, teachers.length, supervisors.length, coordinators.length,
        batches.length, 0, archivedBy || null, overviewMetrics,
      ]
    );
    const archiveId = archiveRes.rows[0].id;

    for (const role of ['student', 'teacher', 'supervisor', 'coordinator']) {
      const list = role === 'student' ? students
        : role === 'teacher' ? teachers
        : role === 'supervisor' ? supervisors
        : coordinators;
      for (const row of list) {
        await client.query(
          `INSERT INTO archive_users
            (archive_period_id, original_user_id, email, role, status, phone, profile, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)`,
          [
            archiveId, row.id, row.email, row.role, row.status, row.phone,
            safeJSON(profileFor(role, row)), row.created_at, row.updated_at,
          ]
        );
      }
    }

    let attendanceTotal = 0;
    for (const batch of batches) {
      const [attCfg, schedRows, attRows, appealRows, gpsRows, docRows, fileRows, evalRows, certRows, tbsRows] = await Promise.all([
        client.query(
          `SELECT time_in_open, time_in_close, time_out_open, time_out_close, timezone, manual_open
           FROM attendance_config WHERE teacher_batch_id = $1`,
          [batch.id]
        ).then((r) => r.rows[0] || null),
        client.query(
          `SELECT id, supervisor_id, duration_type, duration_value, start_date, end_date, created_at
           FROM work_immersion_schedules WHERE teacher_batch_id = $1`,
          [batch.id]
        ).then((r) => r.rows),
        client.query(
          `SELECT sa.* FROM student_attendance sa
           WHERE sa.teacher_batch_id = $1`,
          [batch.id]
        ).then((r) => r.rows),
        client.query(
          `SELECT a.* FROM attendance_appeals a
           WHERE a.teacher_batch_id = $1`,
          [batch.id]
        ).then((r) => r.rows),
        client.query(
          `SELECT g.* FROM gps_logs g
           WHERE g.teacher_batch_id = $1`,
          [batch.id]
        ).then((r) => r.rows),
        client.query(
          `SELECT d.* FROM student_daily_documentation d
           WHERE d.teacher_batch_id = $1`,
          [batch.id]
        ).then((r) => r.rows),
        client.query(
          `SELECT sd.* FROM student_documents sd
           JOIN student_requirement_submissions submission ON submission.id = sd.submission_id
           WHERE (submission.immersion_period_id = $1 AND EXISTS (
             SELECT 1 FROM teacher_batch_students roster
             WHERE roster.teacher_batch_id = $2 AND roster.student_id = sd.student_id
           )) OR (submission.immersion_period_id IS NULL AND sd.student_id = ANY($3::int[]))`,
          [periodId, batch.id, studentPks]
        ).then((r) => r.rows),
        client.query(
          `SELECT e.* FROM student_evaluations e
           WHERE e.batch_id = $1 OR e.student_id = ANY($2::int[])`,
          [batch.id, studentPks]
        ).then((r) => r.rows),
        client.query(
          `SELECT c.* FROM certificates c
           WHERE c.student_id = ANY($1::int[])`,
          [studentPks]
        ).then((r) => r.rows),
        client.query(
          `SELECT tbs.*, s.student_number, s.first_name, s.last_name, u.email AS user_email
           FROM teacher_batch_students tbs
           JOIN students s ON s.id = tbs.student_id
           JOIN users u ON u.id = s.user_id
           WHERE tbs.teacher_batch_id = $1`,
          [batch.id]
        ).then((r) => r.rows),
      ]);

      attendanceTotal += attRows.length;

      await client.query(
        `INSERT INTO archive_teacher_batches
          (archive_period_id, original_batch_id, batch_label, max_students,
           teacher_user_id, teacher_name, supervisor_user_id, supervisor_name,
           coordinator_user_id, coordinator_name,
           attendance_config, work_immersion_schedule, students,
           attendance_records, attendance_appeals, gps_logs,
           daily_documentation, student_documents, evaluations, certificates,
           created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13::jsonb,
                 $14::jsonb,$15::jsonb,$16::jsonb,$17::jsonb,$18::jsonb,$19::jsonb,$20::jsonb,$21)`,
        [
          archiveId, batch.id, batch.batch_label, batch.max_students,
          batch.teacher_user_id,
          [batch.t_first, batch.t_last].filter(Boolean).join(' '),
          batch.supervisor_user_id,
          [batch.sup_first, batch.sup_last].filter(Boolean).join(' '),
          batch.coordinator_user_id,
          [batch.c_first, batch.c_last].filter(Boolean).join(' '),
          safeJSON(attCfg),
          safeJSON(schedRows),
          safeJSON(tbsRows),
          safeJSON(attRows),
          safeJSON(appealRows),
          safeJSON(gpsRows),
          safeJSON(docRows),
          safeJSON(fileRows),
          safeJSON(evalRows),
          safeJSON(certRows),
          batch.created_at,
        ]
      );
    }

    const deploymentsRes = await client.query(
      `SELECT dr.id, dr.coordinator_id, dr.supervisor_id, dr.batch_label, dr.strand, dr.num_students, dr.notes, dr.direction,
              dr.status, dr.responded_at, dr.created_at, dr.teacher_batch_id, dr.workflow_version,
              CASE WHEN dr.workflow_version = 2 THEN jsonb_build_object(
                'partner_id', dr.partner_institution_id, 'teacher_id', dr.teacher_id, 'batch_id', dr.teacher_batch_id,
                'coordinator_batch_id', dr.coordinator_batch_id,
                'teacher_name', (SELECT string_agg(concat_ws(' ', t.first_name, t.last_name), ', ' ORDER BY t.id)
                  FROM teachers t WHERE t.id = dr.teacher_id OR EXISTS (
                    SELECT 1 FROM partner_deployment_teachers link WHERE link.deployment_request_id = dr.id AND link.teacher_id = t.id)),
                'attendance_count', (SELECT count(*) FROM student_attendance attendance WHERE attendance.teacher_batch_id = dr.teacher_batch_id),
                'proposal', dr.proposal, 'confirmed_schedule', dr.confirmed_schedule, 'school_clearance', dr.school_clearance,
                'original_proposal', dr.original_proposal, 'counterproposal', dr.counterproposal, 'agreement', dr.agreement,
                'teacher_ids', COALESCE((SELECT jsonb_agg(link.teacher_id ORDER BY link.teacher_id)
                  FROM partner_deployment_teachers link WHERE link.deployment_request_id = dr.id), '[]'::jsonb),
                'pending_amendment', dr.schedule_amendment,
                'student_assignments', COALESCE((SELECT jsonb_agg(to_jsonb(assignment) ORDER BY assignment.student_id)
                  FROM partner_student_assignments assignment WHERE assignment.deployment_request_id = dr.id), '[]'::jsonb),
                'reassignments', COALESCE((SELECT jsonb_agg(to_jsonb(r) - 'reason' - 'review_notes' ORDER BY r.id)
                  FROM student_reassignment_requests r WHERE r.status = 'approved'
                    AND dr.id IN (r.from_deployment_request_id, r.to_deployment_request_id)), '[]'::jsonb),
                'hours_adjustments', COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id)
                  FROM student_hours_adjustments a WHERE a.deployment_request_id = dr.id), '[]'::jsonb),
                'makeup_workdays', COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id)
                  FROM student_makeup_workdays m WHERE m.teacher_batch_id = dr.teacher_batch_id), '[]'::jsonb),
                'history', COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id)
                  FROM partner_deployment_events e WHERE e.deployment_request_id = dr.id), '[]'::jsonb)
              ) END AS partner_deployment,
              cu.email AS coordinator_email, cu.role AS coordinator_role,
              su.email AS supervisor_email
       FROM deployment_requests dr
       JOIN users cu ON cu.id = dr.coordinator_id
       JOIN users su ON su.id = dr.supervisor_id
       WHERE dr.immersion_period_id = $1 OR (dr.workflow_version = 1 AND cu.immersion_period_id = $1)`,
      [periodId]
    );

    for (const dr of deploymentsRes.rows) {
      const studentsRes = dr.workflow_version === 2 ? await client.query(
        `SELECT s.id AS student_id, u.email, s.first_name, s.last_name,
                s.student_number, s.track_strand, s.section,
                tbs.deployment_started_on, tbs.deployment_ended_on
         FROM teacher_batch_students tbs JOIN students s ON s.id = tbs.student_id
         JOIN users u ON u.id = s.user_id WHERE tbs.teacher_batch_id = $1`,
        [dr.teacher_batch_id]
      ) : await client.query(
        `SELECT drs.student_id, u.email, s.first_name, s.last_name
         FROM deployment_request_students drs
         LEFT JOIN users u ON u.id = drs.student_id
         LEFT JOIN students s ON s.user_id = u.id
         WHERE drs.deployment_request_id = $1`,
        [dr.id]
      );
      const coordName = await client.query(
        `SELECT first_name, last_name FROM coordinators WHERE user_id = $1`,
        [dr.coordinator_id]
      );
      const supName = await client.query(
        `SELECT first_name, last_name FROM supervisors WHERE user_id = $1`,
        [dr.supervisor_id]
      );
      const cName = coordName.rows[0]
        ? `${coordName.rows[0].first_name} ${coordName.rows[0].last_name}`.trim()
        : dr.coordinator_email;
      const sName = supName.rows[0]
        ? `${supName.rows[0].first_name} ${supName.rows[0].last_name}`.trim()
        : dr.supervisor_email;

      await client.query(
        `INSERT INTO archive_deployment_requests
          (archive_period_id, original_request_id, batch_label, strand, num_students,
           notes, direction, status, coordinator_name, supervisor_name,
           student_names, responded_at, created_at, partner_deployment)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14)`,
        [
          archiveId, dr.id, dr.batch_label, dr.strand, dr.num_students,
          dr.notes, dr.direction, dr.status, cName, sName,
          safeJSON(studentsRes.rows), dr.responded_at, dr.created_at, dr.partner_deployment,
        ]
      );
    }

    await client.query(
      `UPDATE archive_periods SET attendance_record_count = $1 WHERE id = $2`,
      [attendanceTotal, archiveId]
    );

    if (batchIds.length) {
      await client.query(`DELETE FROM attendance_config WHERE teacher_batch_id = ANY($1::int[])`, [batchIds]);
    }
    await client.query(
      `DELETE FROM student_requirement_submissions WHERE immersion_period_id = $1 OR student_id = ANY($2::int[])`,
      [periodId, studentPks]
    );
    if (studentPks.length) {
      await client.query(
        `DELETE FROM student_documents WHERE student_id = ANY($1::int[])`,
        [studentPks]
      );
      await client.query(
        `DELETE FROM files WHERE student_id = ANY($1::int[])`,
        [studentPks]
      );
      await client.query(
        `DELETE FROM student_daily_documentation WHERE student_id = ANY($1::int[])`,
        [studentPks]
      );
      await client.query(
        `DELETE FROM certificates WHERE student_id = ANY($1::int[])`,
        [studentPks]
      );
    }
    await client.query(
      `DELETE FROM student_evaluations WHERE student_id = ANY($1::int[]) OR batch_id = ANY($2::int[])`,
      [studentPks, batchIds]
    );

    if (allUserIds.length) {
      await client.query(
        `DELETE FROM feed_likes WHERE user_id = ANY($1::int[])`,
        [allUserIds]
      );
      await client.query(
        `DELETE FROM feed_survey_responses WHERE user_id = ANY($1::int[])`,
        [allUserIds]
      );
      await client.query(
        `DELETE FROM feed_comments WHERE user_id = ANY($1::int[])`,
        [allUserIds]
      );
      await client.query(
        `DELETE FROM feed_posts WHERE author_id = ANY($1::int[])`,
        [allUserIds]
      );
    }

    await client.query(
      'DELETE FROM deployment_requests WHERE id = ANY($1::int[])',
      [deploymentsRes.rows.map(({ id }) => id)]
    );

    if (studentPks.length) {
      const { rows: [feedbackSchema] } = await client.query(`SELECT to_regclass('public.work_immersion_feedback') AS table_name`);
      if (feedbackSchema.table_name) {
        await client.query(`UPDATE public.work_immersion_feedback SET student_id = NULL WHERE student_id = ANY($1::int[])`, [studentPks]);
      }
      await client.query(`DELETE FROM students WHERE id = ANY($1::int[])`, [studentPks]);
    }
    await client.query(`DELETE FROM users WHERE id = ANY($1::int[])`, [allUserIds]);

    await client.query(
      `DELETE FROM teacher_batches WHERE id = ANY($1::int[])`,
      [batchIds]
    );

    await client.query('UPDATE users SET immersion_period_id = NULL WHERE immersion_period_id = $1', [periodId]);
    await client.query("UPDATE immersion_periods SET is_active = false, status = 'completed', updated_at = now() WHERE id = $1", [periodId]);

    await client.query('COMMIT');
    return { archiveId, period };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function listArchivePeriods() {
  const r = await pool.query(
    `SELECT * FROM archive_periods ORDER BY archived_at DESC`
  );
  return r.rows;
}

async function getArchivePeriod(archiveId) {
  const periodRes = await pool.query(
    `SELECT * FROM archive_periods WHERE id = $1`,
    [archiveId]
  );
  const period = periodRes.rows[0];
  if (!period) return null;

  const [users, batches, deployments] = await Promise.all([
    pool.query(
      `SELECT id, original_user_id, email, role, status, phone, profile, created_at, updated_at
       FROM archive_users WHERE archive_period_id = $1
       ORDER BY role, email`,
      [archiveId]
    ).then((r) => r.rows),
    pool.query(
      `SELECT * FROM archive_teacher_batches WHERE archive_period_id = $1
       ORDER BY batch_label`,
      [archiveId]
    ).then((r) => r.rows),
    pool.query(
      `SELECT * FROM archive_deployment_requests WHERE archive_period_id = $1
       ORDER BY created_at DESC`,
      [archiveId]
    ).then((r) => r.rows),
  ]);

  return { ...period, users, batches, deployments };
}

async function previewPeriodArchive(periodId) {
  const period = await loadPeriod(periodId);
  if (!period) return null;

  const plan = await getArchivePlan(period, pool);
  return {
    period: { ...period, status: computePeriodStatus(period.start_date, period.end_date, plan.today) },
    counts: {
      students: plan.students.length,
      teachers: plan.teachers.length,
      supervisors: plan.supervisors.length,
      coordinators: plan.coordinators.length,
      batches: plan.batches.length,
    },
    removedAccounts: plan.removableStudents.length,
    retainedAccounts: plan.students.length - plan.removableStudents.length +
      plan.teachers.length + plan.supervisors.length + plan.coordinators.length,
    blocker: plan.blocker,
    alreadyArchived: plan.alreadyArchived,
  };
}

module.exports = {
  archivePeriod,
  listArchivePeriods,
  getArchivePeriod,
  previewPeriodArchive,
};
