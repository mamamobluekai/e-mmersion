const pool = require('../db');
const { ensureIntakeSchema } = require('./teacherStudentIntake.service');
const { ensureRequirementReviewSchema } = require('../controllers/coordinatorControllers/regexes/requirementsHelpers');
const { ensureDocumentTypesSchema } = require('../controllers/coordinatorControllers/regexes/documentTypeSchema');
const { requireThat } = require('./partnerDeploymentPolicy');
const { nowInManilaDateOnly } = require('../utils/manilaDate');
const { readCompleted, summarizeFinishedRecord, captureChecklist } = require('./teacherFinishedRecords.service');
const { coordinatorStudentScope, coordinatorArchivedState } = require('../utils/coordinatorArchiveScope');

const recordKey = (id, period) => `${id}:${period}`;

function parseKey(key) {
  const ids = typeof key === 'string' && /^[1-9]\d{0,9}:[1-9]\d{0,9}$/.test(key) ? key.split(':').map(Number) : [];
  requireThat(ids.length === 2 && ids.every((id) => id <= 2147483647), 'Choose a valid record.');
  return ids;
}

async function initialize() {
  await ensureIntakeSchema();
  await ensureDocumentTypesSchema();
  await ensureRequirementReviewSchema();
}

async function readStudents(db, actor) {
  const { rows } = await db.query(`
    SELECT record.*, retirement.id IS NOT NULL AS retired, retirement.archived_at AS retired_at,
      links.batch_id, links.archived_at AS batch_archived_at
    FROM coordinator_student_archive record
    LEFT JOIN archive_periods retirement ON retirement.immersion_period_id = record.period_id
    LEFT JOIN LATERAL (
      SELECT batch.batch_id, batch.archived_at FROM coordinator_batch_archive_students member
      JOIN coordinator_batch_archive batch USING (coordinator_id, batch_id, period_id)
      WHERE member.coordinator_id = record.coordinator_id AND member.student_id = record.student_id
        AND member.period_id = record.period_id
      ORDER BY batch.archived_at DESC LIMIT 1
    ) links ON true
    WHERE record.coordinator_id = $1 AND (retirement.id IS NOT NULL OR (
      ${coordinatorArchivedState('record')} AND ${coordinatorStudentScope('record.student_id', 'record.period_id', '$1')}
    ))`, [actor]);
  return rows;
}

async function readBatches(db, actor, key = null) {
  const today = nowInManilaDateOnly();
  const { rows } = await db.query(`
    SELECT batch.id, batch.batch_number, period.id AS period_id, period.academic_year,
      archive_period.id IS NOT NULL AS retired, request.id AS request_id, request.status,
      request.teacher_batch_id, request.schedule_amendment IS NOT NULL AS pending_amendment,
      COALESCE(partner.name, request.batch_label) AS partner_name,
      request.confirmed_schedule->>'end' AS scheduled_end,
      GREATEST(NULLIF(request.confirmed_schedule->>'end', '')::date, makeup.final_day)::text AS final_day,
      COALESCE(roster.members, '[]'::jsonb) AS members,
      EXISTS (
        SELECT 1 FROM partner_student_assignments pending
        WHERE pending.deployment_request_id = request.id AND pending.status = 'pending'
      ) OR EXISTS (
        SELECT 1 FROM student_reassignment_requests pending
        WHERE (pending.from_deployment_request_id = request.id OR pending.to_deployment_request_id = request.id)
          AND pending.status = 'pending'
      ) AS pending_placement
    FROM coordinator_deployment_batches batch
    JOIN deployment_requests request ON request.coordinator_batch_id = batch.id AND request.coordinator_id = batch.coordinator_id
    LEFT JOIN teacher_batches placement ON placement.id = request.teacher_batch_id
    JOIN immersion_periods period ON period.id = COALESCE(request.immersion_period_id, placement.immersion_period_id)
    LEFT JOIN archive_periods archive_period ON archive_period.immersion_period_id = period.id
    LEFT JOIN partner_institutions partner ON partner.id = request.partner_institution_id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id', student.id, 'name', concat_ws(' ', student.first_name, student.last_name),
        'number', student.student_number, 'endedOn', member.deployment_ended_on) ORDER BY student.last_name, student.id) AS members
      FROM teacher_batch_students member JOIN students student ON student.id = member.student_id
      WHERE member.teacher_batch_id = placement.id
    ) roster ON true
    LEFT JOIN LATERAL (
      SELECT max(day) AS final_day
      FROM student_makeup_workdays makeup
      JOIN teacher_batch_students member ON member.teacher_batch_id = makeup.teacher_batch_id AND member.student_id = makeup.student_id
      CROSS JOIN LATERAL unnest(makeup.workdays) dates(day)
      WHERE makeup.teacher_batch_id = placement.id AND (member.deployment_started_on IS NULL OR day >= member.deployment_started_on)
        AND (member.deployment_ended_on IS NULL OR day < member.deployment_ended_on)
    ) makeup ON true
    WHERE batch.coordinator_id = $1 AND batch.creation_key IS NOT NULL AND request.workflow_version = 2
      AND ($2::text IS NULL OR concat(batch.id, ':', period.id) = $2)
    ORDER BY batch.batch_number DESC, request.id`, [actor, key]);
  const batches = new Map();
  for (const row of rows) {
    const key = recordKey(row.id, row.period_id);
    if (!batches.has(key)) batches.set(key, { key, label: `BATCH - ${row.batch_number}`, year: row.academic_year,
      retired: row.retired, deployments: [], blockers: [], studentIds: new Set() });
    const batch = batches.get(key);
    batch.deployments.push({ id: row.request_id, partner: row.partner_name, finalDay: row.final_day,
      status: row.status, members: row.members });
    const closedWithoutPlacement = ['cancelled', 'rejected'].includes(row.status) &&
      row.members.every(({ endedOn }) => endedOn && endedOn <= today);
    if (!closedWithoutPlacement) {
      if (row.status !== 'approved' || !row.teacher_batch_id) batch.blockers.push(`${row.partner_name} has an unresolved deployment.`);
      else if (!row.scheduled_end || !row.final_day || row.final_day >= today) batch.blockers.push(`${row.partner_name} still has open workdays.`);
    }
    if (row.pending_amendment || row.pending_placement) batch.blockers.push(`${row.partner_name} has a pending schedule or placement change.`);
    for (const member of row.members) {
      if (!member.endedOn || member.endedOn > today) batch.studentIds.add(member.id);
    }
  }
  return [...batches.values()];
}

function evaluateBatch(batch, completed) {
  const [batchId, period] = parseKey(batch.key);
  const members = new Map(batch.deployments.flatMap(({ members }) => members.map((member) => [member.id, member])));
  const affectedStudents = [...batch.studentIds].map((id) => ({ ...members.get(id), key: recordKey(id, period) }));
  const blockers = [...new Set([...batch.blockers, ...[...batch.studentIds]
    .filter((id) => completed.get(recordKey(id, period))?.coordinator_batch_id !== batchId)
    .map((id) => `${members.get(id).name} has an incomplete immersion record.`)])];
  const { studentIds, ...snapshot } = batch;
  return { ...snapshot, affectedStudents, blockers, eligible: !batch.retired && !blockers.length };
}

async function listCoordinatorArchive(actor) {
  await initialize();
  const [completed, savedStudents, batches, savedBatches, retiredBatches] = await Promise.all([
    readCompleted(pool, actor, null, { coordinator: true }),
    readStudents(pool, actor),
    readBatches(pool, actor),
    pool.query(`SELECT batch.*, retirement.id IS NOT NULL AS retired FROM coordinator_batch_archive batch
      LEFT JOIN archive_periods retirement ON retirement.immersion_period_id = batch.period_id
      WHERE batch.coordinator_id = $1 AND (retirement.id IS NOT NULL OR EXISTS (
        SELECT 1 FROM coordinator_deployment_batches owner WHERE owner.id = batch.batch_id AND owner.coordinator_id = $1
      ))`, [actor]),
    pool.query(`SELECT batch.id, batch.batch_number, period.immersion_period_id AS period_id, period.academic_year, period.archived_at,
      jsonb_agg(jsonb_build_object('id', request.original_request_id, 'partner', request.batch_label,
        'status', request.status, 'finalDay', request.partner_deployment->'confirmed_schedule'->>'end',
        'members', roster.members) ORDER BY request.original_request_id) AS deployments
      FROM coordinator_deployment_batches batch
      JOIN archive_deployment_requests request ON (request.partner_deployment->>'coordinator_batch_id')::int = batch.id
      JOIN archive_periods period ON period.id = request.archive_period_id
      CROSS JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id', student->>'student_id',
          'name', concat_ws(' ', student->>'first_name', student->>'last_name'),
          'number', student->>'student_number', 'endedOn', student->>'deployment_ended_on')), '[]'::jsonb) AS members
        FROM jsonb_array_elements(request.student_names) AS students(student)
      ) roster
      WHERE batch.coordinator_id = $1 AND batch.creation_key IS NOT NULL
      GROUP BY batch.id, period.immersion_period_id, period.academic_year, period.archived_at`, [actor]),
  ]);
  const eligible = new Map(completed.map((row) => [recordKey(row.student_id, row.period_id), row]));
  const archivedKeys = new Set(savedStudents.filter((row) => {
    const active = eligible.get(recordKey(row.student_id, row.period_id));
    return active?.submission_id === row.submission_id && active.submission_version === row.submission_version;
  })
    .map((row) => recordKey(row.student_id, row.period_id)));
  const savedBatchKeys = new Set(savedBatches.rows.map((row) => recordKey(row.batch_id, row.period_id)));
  return {
    students: [...eligible].filter(([key]) => !archivedKeys.has(key)).map(([, row]) => ({
      ...summarizeFinishedRecord(row), partner: row.partner_name, batch: row.batch_label,
    })),
    batches: batches.filter((row) => !row.retired && !savedBatchKeys.has(row.key)).map((row) => evaluateBatch(row, eligible)),
    archivedStudents: savedStudents.map(({ snapshot, archived_at, batch_archived_at, retired, retired_at, batch_id, period_id }) => {
      const { checklist, progress, ...student } = snapshot;
      return { ...student, archivedAt: archived_at || batch_archived_at || retired_at, retired, batchKey: batch_id ? recordKey(batch_id, period_id) : null };
    }),
    archivedBatches: [
      ...savedBatches.rows.map(({ snapshot, archived_at, retired }) => ({ ...snapshot, archivedAt: archived_at, retired })),
      ...retiredBatches.rows.filter((row) => !savedBatchKeys.has(recordKey(row.id, row.period_id))).map((row) => ({
        key: recordKey(row.id, row.period_id), label: `BATCH - ${row.batch_number}`, year: row.academic_year,
        deployments: row.deployments, retired: true, archivedAt: row.archived_at,
      })),
    ],
  };
}

async function saveStudent(db, actor, row, individual) {
  const checklist = await captureChecklist(db, row.submission_id);
  const snapshot = { ...summarizeFinishedRecord(row), partner: row.partner_name, batch: row.batch_label, checklist,
    progress: { hours: row.hours, attendance: row.attendance, documentation: row.documentation, days: row.days } };
  await db.query(`INSERT INTO coordinator_student_archive
    (coordinator_id, student_id, period_id, submission_id, submission_version, snapshot, archived_at)
    VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7 THEN now() END)
    ON CONFLICT (coordinator_id, student_id, period_id) DO UPDATE SET
      submission_id = EXCLUDED.submission_id, submission_version = EXCLUDED.submission_version, snapshot = EXCLUDED.snapshot,
      archived_at = COALESCE(coordinator_student_archive.archived_at, EXCLUDED.archived_at)
    WHERE coordinator_student_archive.submission_version IS DISTINCT FROM EXCLUDED.submission_version
      OR coordinator_student_archive.submission_id <> EXCLUDED.submission_id
      OR NOT ${coordinatorArchivedState('coordinator_student_archive')}
      OR ($7 AND coordinator_student_archive.archived_at IS NULL)`,
  [actor, row.student_id, row.period_id, row.submission_id, row.submission_version, snapshot, individual]);
}

async function getSavedStudent(db, actor, key) {
  const [student, period] = parseKey(key);
  const { rows: [record] } = await db.query(`SELECT record.*, school_archive.id IS NOT NULL AS retired,
      EXISTS (SELECT 1 FROM coordinator_batch_archive_students member
        WHERE member.coordinator_id = $1 AND member.student_id = $2 AND member.period_id = $3) AS in_batch_archive
    FROM coordinator_student_archive record LEFT JOIN archive_periods school_archive ON school_archive.immersion_period_id = record.period_id
    WHERE record.coordinator_id = $1 AND record.student_id = $2 AND record.period_id = $3
      AND (school_archive.id IS NOT NULL OR (
        ${coordinatorArchivedState('record')} AND ${coordinatorStudentScope('$2', '$3', '$1')}
      ))`, [actor, student, period]);
  requireThat(record, 'Archived record is unavailable.', 404);
  return record;
}

async function changeCoordinatorArchive(actor, { action, kind, year, keys, members }) {
  requireThat(['archive', 'restore'].includes(action) && ['student', 'batch'].includes(kind) &&
    typeof year === 'string' && year.trim().length && year.length <= 50 && Array.isArray(keys) && keys.length &&
    new Set(keys).size === keys.length && (kind !== 'batch' || keys.length === 1), 'Choose records from one school year.');
  const pairs = keys.map(parseKey);
  await initialize();
  const db = await pool.connect();
  try {
    await db.query('SELECT pg_advisory_lock(71, $1::int)', [actor]);
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await db.query('SELECT id FROM immersion_periods WHERE id = ANY($1::int[]) ORDER BY id FOR SHARE', [pairs.map(([, period]) => period)]);
    if (action === 'restore') {
      for (const key of keys) {
        const [id, period] = parseKey(key);
        if (kind === 'student') {
          const record = await getSavedStudent(db, actor, key);
          requireThat(record.snapshot.year === year && !record.retired, 'This student record is available for review only.', 409);
          requireThat(!record.in_batch_archive, 'Restore the archived batch before restoring this student individually.', 409);
          await db.query(`UPDATE coordinator_student_archive SET archived_at = NULL
            WHERE coordinator_id = $1 AND student_id = $2 AND period_id = $3`, [actor, id, period]);
        } else {
          const { rows: [record] } = await db.query(`SELECT batch.snapshot, retirement.id IS NOT NULL AS retired
            FROM coordinator_batch_archive batch
            LEFT JOIN archive_periods retirement ON retirement.immersion_period_id = batch.period_id
            WHERE batch.coordinator_id = $1 AND batch.batch_id = $2 AND batch.period_id = $3
              AND (retirement.id IS NOT NULL OR EXISTS (
                SELECT 1 FROM coordinator_deployment_batches owner WHERE owner.id = $2 AND owner.coordinator_id = $1
              ))`, [actor, id, period]);
          requireThat(record, 'Archived batch is unavailable.', 404);
          requireThat(record.snapshot.year === year && !record.retired, 'This batch is available for review only.', 409);
          await db.query('DELETE FROM coordinator_batch_archive WHERE coordinator_id = $1 AND batch_id = $2 AND period_id = $3', [actor, id, period]);
        }
      }
    } else {
      let studentKeys = keys;
      let batch;
      if (kind === 'batch') {
        const [[id, period]] = pairs;
        await db.query(`SELECT id FROM deployment_requests WHERE coordinator_id = $1 AND coordinator_batch_id = $2
          ORDER BY id FOR UPDATE`, [actor, id]);
        [batch] = await readBatches(db, actor, keys[0]);
        requireThat(batch?.year === year && !batch.retired, 'This batch is unavailable for this school year.', 409);
        studentKeys = [...batch.studentIds].map((id) => recordKey(id, period));
        requireThat(Array.isArray(members) && members.length === studentKeys.length &&
          new Set(members).size === studentKeys.length && studentKeys.every((key) => members.includes(key)),
        'The batch roster changed. Review the selection again.', 409);
      }
      await db.query(`SELECT submission.id FROM student_requirement_submissions submission
        WHERE concat(submission.student_id, ':', submission.immersion_period_id) = ANY($2::text[])
          AND ${coordinatorStudentScope('submission.student_id', 'submission.immersion_period_id', '$1')}
        ORDER BY submission.id FOR UPDATE`, [actor, studentKeys]);
      const completed = new Map((await readCompleted(db, actor, studentKeys, { coordinator: true, detailed: true }))
        .map((row) => [recordKey(row.student_id, row.period_id), row]));
      if (batch) {
        const snapshot = evaluateBatch(batch, completed);
        requireThat(snapshot.eligible, snapshot.blockers.join(' ') || 'This batch is unavailable.', 409);
        const [[id, period]] = pairs;
        const archived = await db.query(`INSERT INTO coordinator_batch_archive (coordinator_id, batch_id, period_id, snapshot)
          VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [actor, id, period, snapshot]);
        requireThat(archived.rowCount, 'This batch is already archived. Refresh the list.', 409);
        for (const key of studentKeys) {
          const row = completed.get(key);
          await saveStudent(db, actor, row, false);
          await db.query(`INSERT INTO coordinator_batch_archive_students (coordinator_id, batch_id, period_id, student_id)
            VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [actor, id, period, row.student_id]);
        }
      } else {
        for (const key of studentKeys) {
          const row = completed.get(key);
          if (row?.academic_year !== year) {
            const [student, period] = parseKey(key);
            const { rows: [record] } = await db.query(`SELECT concat_ws(' ', first_name, last_name) AS name
              FROM students WHERE id = $2 AND ${coordinatorStudentScope('$2', '$3', '$1')}`, [actor, student, period]);
            requireThat(false, record ? `${record.name} is unavailable for this school year or no longer meets the completion requirements.` :
              'A selected student record is unavailable.', 409);
          }
          await saveStudent(db, actor, row, true);
        }
      }
    }
    await db.query('COMMIT');
    return { updated: keys.length };
  } catch (error) {
    await db.query('ROLLBACK');
    if (['40001', '40P01'].includes(error.code)) requireThat(false, 'Records changed. Review the selection again.', 409);
    throw error;
  } finally {
    try { await db.query('SELECT pg_advisory_unlock(71, $1::int)', [actor]); }
    finally { db.release(); }
  }
}

async function readFiles(actor, record, documentIds) {
  if (record.retired || !documentIds.length) return [];
  const { rows } = await pool.query(`SELECT doc.id, doc.original_name, doc.cloudinary_url, doc.file_path
    FROM student_documents doc JOIN students ON students.id = doc.student_id AND students.archived_at IS NULL
    JOIN student_requirement_submissions submission ON submission.id = doc.submission_id AND submission.immersion_period_id = $5
    WHERE doc.id = ANY($1::int[]) AND doc.submission_id = $2 AND doc.student_id = $3
      AND ${coordinatorStudentScope('$3', '$5', '$4')}
      AND NOT EXISTS (SELECT 1 FROM archive_periods WHERE immersion_period_id = $5)`,
  [documentIds, record.submission_id, record.student_id, actor, record.period_id]);
  return rows;
}

async function getCoordinatorArchivedStudent(actor, key) {
  const record = await getSavedStudent(pool, actor, key);
  const files = await readFiles(actor, record, record.snapshot.checklist.flatMap(({ documents }) => documents.map(({ id }) => id)));
  const available = new Set(files.filter(({ cloudinary_url, file_path }) => cloudinary_url || file_path).map(({ id }) => id));
  return { ...record.snapshot, retired: record.retired, checklist: record.snapshot.checklist.map((item) => ({
    ...item, documents: item.documents.map((document) => ({ ...document, available: available.has(document.id) })),
  })) };
}

async function getCoordinatorArchiveFile(actor, key, documentId) {
  const id = Number(documentId);
  requireThat(Number.isInteger(id) && id > 0 && id <= 2147483647, 'File not found.', 404);
  const record = await getSavedStudent(pool, actor, key);
  requireThat(record.snapshot.checklist.some(({ documents }) => documents.some((doc) => doc.id === id)), 'File not found.', 404);
  const [file] = await readFiles(actor, record, [id]);
  requireThat(file, 'File not found.', 404);
  return file;
}

module.exports = { listCoordinatorArchive, changeCoordinatorArchive, getCoordinatorArchivedStudent, getCoordinatorArchiveFile };
