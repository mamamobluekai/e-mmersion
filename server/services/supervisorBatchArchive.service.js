const pool = require('../db');
const { nowInManilaDateOnly } = require('../utils/manilaDate');
const { positiveId, requireThat } = require('./partnerDeploymentPolicy');
const { loadSupervisorProgress } = require('./supervisorProgress.service');
const { liveBatchAccess } = require('../utils/immersionBatchAccess');

const keyPattern = /^\d+:(coordinatorBatchId|batchId):[1-9]\d*$/;

const archives = {
  supervisor: {
    table: 'supervisor_batch_archive_events', owner: 'supervisor_id', lock: 67,
    retiredAccess: 'snapshot.supervisor_user_id = $1',
  },
  teacher: {
    table: 'teacher_batch_archive_events', owner: 'teacher_user_id', lock: 68,
    retiredAccess: `(snapshot.teacher_user_id = $1 OR EXISTS (
      SELECT 1 FROM teachers teacher WHERE teacher.user_id = $1
        AND request.partner_deployment->'teacher_ids' @> jsonb_build_array(teacher.id)
    ))`,
  },
};

async function record(client, userId, batch, action, { table, owner }) {
  const { label, year, periodId, finalDay, reason } = batch;
  const { rows: [event] } = await client.query(`
    INSERT INTO ${table} (${owner}, batch_key, action, actor_id, batch_snapshot)
    VALUES ($1, $2, $3, $4, $5) RETURNING occurred_at`,
  [userId, batch.key, action, action === 'reopen' ? null : userId, { label, year, periodId, finalDay, reason }]);
  return event.occurred_at;
}

async function listBatches(client, userId, role, lockDeployments) {
  const archive = archives[role];
  if (lockDeployments) {
    // Schedule writers take the same request lock. Lock by ID to match publishing.
    await client.query(`
      SELECT dr.id FROM deployment_requests dr
      JOIN teacher_batches tb ON tb.id = dr.teacher_batch_id
      WHERE ${liveBatchAccess[role]} AND dr.workflow_version = 2
      ORDER BY dr.id FOR UPDATE OF dr`, [userId]);
  }
  const { rows } = await client.query(`
    SELECT tb.id AS request_id, tb.batch_label, dr.id AS partner_request_id,
      dr.confirmed_schedule - 'student_ids' AS confirmed_schedule,
      dr.coordinator_batch_id, cb.batch_number, c.school AS coordinator_school,
      dr.partner_institution_id, pi.name AS partner_name,
      NULLIF(concat_ws(' ', supervisor.first_name, supervisor.last_name), '') AS supervisor_name,
      COALESCE(dr.immersion_period_id, tb.immersion_period_id) AS period_id, ip.academic_year,
      GREATEST((dr.confirmed_schedule->>'end')::date, makeup.last_day)::text AS final_day,
      dr.schedule_amendment IS NOT NULL AS pending_amendment,
      (dr.confirmed_schedule->>'end') IS NULL AS missing_end
    FROM deployment_requests dr
    JOIN teacher_batches tb ON tb.id = dr.teacher_batch_id AND tb.archived_at IS NULL
    JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
    LEFT JOIN coordinators c ON c.id = tb.coordinator_id
    LEFT JOIN supervisors supervisor ON supervisor.user_id = dr.supervisor_id
    LEFT JOIN coordinator_deployment_batches cb ON cb.id = dr.coordinator_batch_id
    LEFT JOIN immersion_periods ip ON ip.id = COALESCE(dr.immersion_period_id, tb.immersion_period_id)
    LEFT JOIN LATERAL (
      SELECT max(workday) AS last_day
      FROM student_makeup_workdays makeup
      JOIN teacher_batch_students member ON member.teacher_batch_id = makeup.teacher_batch_id
        AND member.student_id = makeup.student_id
      CROSS JOIN LATERAL unnest(makeup.workdays) AS dates(workday)
      WHERE makeup.teacher_batch_id = tb.id
        AND (member.deployment_started_on IS NULL OR workday >= member.deployment_started_on)
        AND (member.deployment_ended_on IS NULL OR workday < member.deployment_ended_on)
    ) makeup ON true
    WHERE ${liveBatchAccess[role]} AND dr.workflow_version = 2 AND dr.status = 'approved'
    ORDER BY COALESCE(cb.created_at, tb.created_at) DESC, tb.id DESC`, [userId]);
  const { rows: events } = await client.query(`
    SELECT DISTINCT ON (batch_key) batch_key, action, occurred_at, batch_snapshot
    FROM ${archive.table} WHERE ${archive.owner} = $1 ORDER BY batch_key, id DESC`, [userId]);
  const latest = new Map(events.map((event) => [event.batch_key, event]));
  const groups = new Map();
  const today = nowInManilaDateOnly();
  for (const row of rows) {
    const { period_id, academic_year, final_day, pending_amendment, missing_end, ...deployment } = row;
    const field = row.coordinator_batch_id ? 'coordinatorBatchId' : 'batchId';
    const id = row.coordinator_batch_id || row.request_id;
    const key = `${period_id || 0}:${field}:${id}`;
    if (!groups.has(key)) groups.set(key, {
      key, periodId: period_id, year: academic_year || 'Unspecified school year',
      label: row.batch_number ? `Batch ${row.batch_number}` : row.batch_label,
      school: row.coordinator_school, filters: { [field]: id, immersionPeriodId: period_id ?? 0 },
      finalDay: null, deployments: [], blockers: [], pendingAmendment: false,
    });
    const group = groups.get(key);
    group.deployments.push(deployment);
    if (final_day && (!group.finalDay || final_day > group.finalDay)) group.finalDay = final_day;
    if (missing_end || !final_day) group.blockers.push(`${row.partner_name} has no confirmed end date.`);
    else if (final_day >= today) group.blockers.push(`${row.partner_name} has workdays through ${final_day}.`);
    if (pending_amendment) {
      group.pendingAmendment = true;
      group.blockers.push(`${row.partner_name} has a pending schedule amendment.`);
    }
  }

  const batches = [];
  for (const group of groups.values()) {
    const event = latest.get(group.key);
    let archivedAt = event?.action === 'archive' ? event.occurred_at : null;
    const scheduleExtended = group.finalDay && (group.finalDay >= today || group.finalDay > event?.batch_snapshot.finalDay);
    if (archivedAt && (scheduleExtended || group.pendingAmendment)) {
      const reason = scheduleExtended ? 'New confirmed workdays' : 'Pending schedule amendment';
      await record(client, userId, { ...group, reason }, 'reopen', archive);
      archivedAt = null;
    }
    batches.push({ ...group, archivedAt, eligible: group.blockers.length === 0, retired: false });
  }
  const { rows: retiredRows } = await client.query(`
    SELECT snapshot.original_batch_id AS request_id, snapshot.batch_label, request.original_request_id AS partner_request_id,
      COALESCE(pi.name, snapshot.batch_label) AS partner_name, period.immersion_period_id AS period_id,
      period.id AS archive_period_id, period.academic_year, period.archived_at,
      batch.id AS coordinator_batch_id, batch.batch_number,
      GREATEST(request.partner_deployment->'confirmed_schedule'->>'end',
        (SELECT max(day) FROM jsonb_array_elements(COALESCE(request.partner_deployment->'makeup_workdays', '[]'::jsonb)) makeup
         JOIN LATERAL jsonb_array_elements(snapshot.students) member
           ON member->>'student_id' = makeup->>'student_id'
         CROSS JOIN LATERAL jsonb_array_elements_text(makeup->'workdays') dates(day)
         WHERE (member->>'deployment_started_on' IS NULL OR dates.day >= member->>'deployment_started_on')
           AND (member->>'deployment_ended_on' IS NULL OR dates.day < member->>'deployment_ended_on'))) AS final_day
    FROM archive_teacher_batches snapshot
    JOIN archive_periods period ON period.id = snapshot.archive_period_id
    LEFT JOIN archive_deployment_requests request ON request.archive_period_id = snapshot.archive_period_id
      AND (request.partner_deployment->>'batch_id')::int = snapshot.original_batch_id
    LEFT JOIN coordinator_deployment_batches batch ON batch.id = (request.partner_deployment->>'coordinator_batch_id')::int
    LEFT JOIN partner_institutions pi ON pi.id = (request.partner_deployment->>'partner_id')::int
    WHERE ${archive.retiredAccess}
    ORDER BY period.archived_at DESC, snapshot.original_batch_id DESC`, [userId]);
  const retiredGroups = new Map();
  for (const row of retiredRows) {
    const { period_id, archive_period_id, academic_year, archived_at, final_day, ...deployment } = row;
    const field = row.coordinator_batch_id ? 'coordinatorBatchId' : 'batchId';
    const key = `${period_id || 0}:${field}:${row.coordinator_batch_id || row.request_id}`;
    if (groups.has(key)) continue;
    const event = latest.get(key);
    if (!retiredGroups.has(key)) retiredGroups.set(key, {
      key, periodId: period_id, archivePeriodId: archive_period_id, year: academic_year || 'Unspecified school year',
      label: row.batch_number ? `Batch ${row.batch_number}` : row.batch_label,
      archivedAt: event?.action === 'archive' ? event.occurred_at : archived_at,
      finalDay: null, deployments: [], blockers: [], eligible: false, retired: true,
    });
    const group = retiredGroups.get(key);
    if (!group.deployments.some(({ request_id }) => request_id === row.request_id)) group.deployments.push(deployment);
    if (final_day && (!group.finalDay || final_day > group.finalDay)) group.finalDay = final_day;
  }
  return [...batches, ...retiredGroups.values()];
}

async function withBatches(userId, operation, { role = 'supervisor', lockDeployments = false } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [archives[role].lock, userId]);
    const batches = await listBatches(client, userId, role, lockDeployments);
    const result = await operation(client, batches);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function getSupervisorArchive(userId, role = 'supervisor') {
  return withBatches(userId, (_client, batches) => ({ batches }), { role });
}

function selectArchiveBatches(batches, { keys, year }) {
  const byKey = new Map(batches.map((batch) => [batch.key, batch]));
  return keys.map((key) => {
    const batch = byKey.get(key);
    requireThat(batch && batch.year === year, 'Batch not found for this school year.', 404);
    requireThat(!batch.retired, 'The school-wide archive has retired this batch.', 409);
    return batch;
  });
}

function validateArchiveSelection({ keys, year }) {
  requireThat(typeof year === 'string' &&
    Array.isArray(keys) && keys.length > 0 && new Set(keys).size === keys.length &&
    keys.every((key) => typeof key === 'string' && keyPattern.test(key)), 'Choose batches from one school year.');
}

function changeSupervisorArchive(userId, selection, role = 'supervisor') {
  const { action } = selection;
  requireThat(['archive', 'restore'].includes(action), 'Choose an archive action.');
  validateArchiveSelection(selection);
  return withBatches(userId, async (client, batches) => {
    const selected = selectArchiveBatches(batches, selection);
    for (const batch of selected) {
      if (action === 'archive' && !batch.archivedAt) requireThat(batch.eligible, batch.blockers.join(' '), 409);
    }
    for (const batch of selected) {
      if (action === 'archive' && !batch.archivedAt) batch.archivedAt = await record(client, userId, batch, action, archives[role]);
      if (action === 'restore' && batch.archivedAt) {
        await record(client, userId, batch, action, archives[role]);
        batch.archivedAt = null;
      }
    }
    return { batches };
  }, { role, lockDeployments: true });
}

async function findBatch(userId, key, role) {
  requireThat(keyPattern.test(key), 'Invalid batch.');
  const { batches } = await getSupervisorArchive(userId, role);
  const batch = batches.find((item) => item.key === key);
  requireThat(batch, 'Batch not found.', 404);
  return batch;
}

async function getArchivedTeacherStudent(userId, key, batchId, studentId) {
  const batch = await findBatch(userId, key, 'teacher');
  const placementId = positiveId(batchId);
  requireThat(!batch.retired && batch.deployments.some(({ request_id }) => request_id === placementId),
    'Deployment not found.', 404);
  return loadSupervisorProgress(userId, { role: 'teacher', batchId: placementId, studentId: positiveId(studentId) });
}

async function getSupervisorArchiveDetails(userId, key, role = 'supervisor') {
  const batch = await findBatch(userId, key, role);
  const ids = batch.deployments.map(({ request_id }) => request_id);
  if (batch.retired) {
    const { rows } = await pool.query(`
      SELECT snapshot.original_batch_id AS batch_id, snapshot.batch_label,
        snapshot.students, snapshot.attendance_records, snapshot.daily_documentation,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('student_id', entry->'student_id',
           'overall_score', entry->'overall_score', 'overall_percentage', entry->'overall_percentage')), '[]'::jsonb)
         FROM jsonb_array_elements(COALESCE(snapshot.evaluations, '[]'::jsonb)) entry
         WHERE (entry->>'batch_id')::int = snapshot.original_batch_id
           AND (entry->>'evaluator_id')::int = snapshot.supervisor_user_id
           AND (entry->>'overall_score' IS NOT NULL OR entry->>'overall_percentage' IS NOT NULL)) AS evaluations
      FROM archive_teacher_batches snapshot
      LEFT JOIN archive_deployment_requests request ON request.archive_period_id = snapshot.archive_period_id
        AND (request.partner_deployment->>'batch_id')::int = snapshot.original_batch_id
      WHERE ${archives[role].retiredAccess} AND snapshot.archive_period_id = $2
        AND snapshot.original_batch_id = ANY($3::int[])`, [userId, batch.archivePeriodId, ids]);
    const deployments = rows.map((row) => ({
      batch: { batch_id: row.batch_id, batch_label: row.batch_label,
        partner_name: batch.deployments.find(({ request_id }) => request_id === row.batch_id)?.partner_name },
      students: (row.students || []).map(({ student_id, student_number, first_name, last_name }) => {
        const attendance = (row.attendance_records || []).filter((entry) => entry.student_id === student_id);
        const documents = (row.daily_documentation || []).filter((entry) => entry.student_id === student_id);
        const attendanceByDate = new Map(attendance.map((entry) => [entry.date, entry]));
        const docsByDate = new Map(documents.map((entry) => [entry.date, entry.status]));
        const dates = [...new Set([...attendanceByDate.keys(), ...docsByDate.keys()])].sort();
        return {
          student_id, student_number, first_name, last_name,
          attendance: { completed: attendance.filter(({ check_in_time, check_out_time }) => check_in_time && check_out_time).length },
          documentation: { completed: documents.filter(({ status }) => ['reviewed', 'graded'].includes(status)).length },
          evaluation: row.evaluations.find((entry) => entry.student_id === student_id),
          days: dates.map((date) => ({
            date, attendance: attendanceByDate.get(date)?.status || 'No saved attendance',
            documentation: docsByDate.get(date) || 'No saved documentation',
          })),
        };
      }),
    }));
    return { batch, deployments };
  }
  return getLiveArchiveDetails(userId, role, batch, ids);
}

async function getLiveArchiveDetails(userId, role, batch, ids) {
  const [deployments, evaluations, appeals] = await Promise.all([
    Promise.all(ids.map((batchId) => loadSupervisorProgress(userId, { batchId, role }))),
    pool.query(`SELECT DISTINCT ON (evaluation.batch_id, evaluation.student_id)
      evaluation.batch_id, evaluation.student_id, evaluation.overall_score, evaluation.overall_percentage
      FROM student_evaluations evaluation
      JOIN teacher_batches tb ON tb.id = evaluation.batch_id AND tb.archived_at IS NULL
      JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2
        AND dr.status = 'approved' AND dr.supervisor_id = evaluation.evaluator_id
      WHERE ${liveBatchAccess[role]} AND tb.id = ANY($2::int[])
        AND (evaluation.overall_score IS NOT NULL OR evaluation.overall_percentage IS NOT NULL)
      ORDER BY evaluation.batch_id, evaluation.student_id, evaluation.updated_at DESC NULLS LAST, evaluation.id DESC`, [userId, ids]),
    pool.query(`SELECT (SELECT count(*) FROM grade_appeals WHERE batch_id = ANY($1::int[]) AND status = 'pending')::int
      + (SELECT count(*) FROM attendance_appeals WHERE teacher_batch_id = ANY($1::int[]) AND status = 'pending')::int AS count`, [ids]),
  ]);
  const grades = new Map(evaluations.rows.map((entry) => [`${entry.batch_id}:${entry.student_id}`, entry]));
  for (const deployment of deployments) {
    for (const student of deployment.students) {
      student.evaluation = grades.get(`${deployment.batch.batch_id}:${student.student_id}`);
      student.complete = Boolean(student.evaluation && student.requirements.complete &&
        student.hours.required > 0 && student.hours.remaining === 0);
    }
  }
  return { batch, deployments, pendingAppeals: appeals.rows[0].count };
}

async function reviewArchiveSelection(userId, selection, role) {
  validateArchiveSelection(selection);
  const { batches } = await getSupervisorArchive(userId, role);
  const selected = selectArchiveBatches(batches, selection);
  for (const batch of selected) {
    requireThat(batch.archivedAt || batch.eligible, batch.blockers.join(' '), 409);
  }
  const warnings = [];
  for (const batch of selected) {
    const ids = batch.deployments.map(({ request_id }) => request_id);
    const { deployments, pendingAppeals } = await getLiveArchiveDetails(userId, role, batch, ids);
    const students = deployments.flatMap((deployment) => deployment.students);
    warnings.push({
      key: batch.key,
      missingEvaluations: students.filter((student) => !student.evaluation).length,
      incompleteHours: students.filter(({ hours }) => hours.remaining > 0).length,
      pendingAppeals,
      incompleteDocumentation: students.filter(({ documentation }) => documentation.completed < documentation.total).length,
    });
  }
  return { warnings };
}

module.exports = {
  getSupervisorArchive, changeSupervisorArchive, getSupervisorArchiveDetails, getArchivedTeacherStudent, reviewArchiveSelection,
};
