const pool = require('../db');
const { teacherReviewScope, ensureIntakeSchema } = require('./teacherStudentIntake.service');
const { ensureRequirementReviewSchema } = require('../controllers/coordinatorControllers/regexes/requirementsHelpers');
const { ensureDocumentTypesSchema } = require('../controllers/coordinatorControllers/regexes/documentTypeSchema');
const { loadPlacementProgress } = require('./studentPlacementProgress.service');
const { nowInManilaDateOnly } = require('../utils/manilaDate');
const { requireThat } = require('./partnerDeploymentPolicy');

const keyPattern = /^[1-9]\d{0,9}:[1-9]\d{0,9}$/;
const recordKey = (studentId, periodId) => `${studentId}:${periodId}`;

async function readSaved(db, teacherId, keys = null) {
  const { rows } = await db.query(`
    SELECT finished.student_id, finished.immersion_period_id, finished.submission_id,
      finished.submission_version::text AS submission_version,
      finished.record_snapshot, finished.archived_at, finished.restored_at,
      account.immersion_period_id AS current_period,
      school_archive.archived_at AS school_archived_at,
      (school_archive.id IS NOT NULL OR student.archived_at IS NOT NULL OR student.id IS NULL) AS retired
    FROM teacher_finished_student_records finished
    LEFT JOIN students student ON student.id = finished.student_id
    LEFT JOIN users account ON account.id = student.user_id
    LEFT JOIN LATERAL (
      SELECT id, archived_at FROM archive_periods WHERE immersion_period_id = finished.immersion_period_id
    ) school_archive ON true
    WHERE finished.teacher_user_id = $1
      AND (school_archive.id IS NOT NULL OR ${teacherReviewScope('student', '$1', 'finished.immersion_period_id')})
      AND ($2::text[] IS NULL OR concat(finished.student_id, ':', finished.immersion_period_id) = ANY($2::text[]))
    ORDER BY finished.archived_at DESC NULLS LAST, finished.student_id`, [teacherId, keys]);
  return rows;
}

async function readCompleted(db, actorId, keys = null, { coordinator = false, detailed = false } = {}) {
  const today = nowInManilaDateOnly();
  const evaluated = `EXISTS (
    SELECT 1 FROM student_evaluations evaluation
    JOIN users evaluator ON evaluator.id = evaluation.evaluator_id AND evaluator.role = 'supervisor'
    WHERE evaluation.student_id = student.id AND evaluation.batch_id = placement.id
      AND (evaluation.overall_score IS NOT NULL OR evaluation.overall_percentage IS NOT NULL)
  )`;
  const { rows } = await db.query(`
    SELECT DISTINCT ON (student.id, period.id)
      student.id AS student_id, account.id AS user_id, student.student_number,
      concat_ws(' ', student.first_name, NULLIF(student.middle_name, ''), student.last_name, NULLIF(student.suffix, '')) AS student_name,
      CASE WHEN student.uploaded_by_teacher_id IS NOT NULL THEN account.created_at END AS uploaded_at,
      period.id AS period_id, period.academic_year, placement.id AS batch_id,
      placement.batch_label, deployment.coordinator_batch_id, partner.name AS partner_name,
      submission.id AS submission_id, submission.updated_at::text AS submission_version,
      submission.status AS submission_status, submission.submitted_at, submission.reviewed_at,
      ${evaluated} AS evaluated
    FROM students student
    JOIN users account ON account.id = student.user_id AND account.role = 'student'
    JOIN student_requirement_submissions submission ON submission.student_id = student.id
    JOIN immersion_periods period ON period.id = submission.immersion_period_id
    JOIN teacher_batch_students member ON member.student_id = student.id
    JOIN teacher_batches placement ON placement.id = member.teacher_batch_id AND placement.archived_at IS NULL
    JOIN deployment_requests deployment ON deployment.teacher_batch_id = placement.id
      AND deployment.status = 'approved' AND deployment.workflow_version = 2
      AND COALESCE(deployment.immersion_period_id, placement.immersion_period_id) = period.id
    LEFT JOIN partner_institutions partner ON partner.id = deployment.partner_institution_id
    WHERE student.archived_at IS NULL AND ${coordinator ? 'deployment.coordinator_id = $1' : teacherReviewScope('student', '$1', 'period.id')}
      AND lower(trim(submission.status)) = 'approved'
      AND (member.deployment_ended_on IS NULL OR member.deployment_ended_on > $2::date)
      AND COALESCE(member.deployment_started_on, NULLIF(deployment.confirmed_schedule->>'start', '')::date) <= $2::date
      AND ($3::text[] IS NULL OR concat(student.id, ':', period.id) = ANY($3::text[]))
      AND NOT EXISTS (SELECT 1 FROM archive_periods archive WHERE archive.immersion_period_id = period.id)
      ${coordinator ? '' : `AND ${evaluated}`}
    ORDER BY student.id, period.id, member.assigned_at DESC, placement.id DESC`, [actorId, today, keys]);
  const byPeriod = new Map();
  for (const row of rows) {
    if (!row.evaluated) continue;
    if (!byPeriod.has(row.period_id)) byPeriod.set(row.period_id, []);
    byPeriod.get(row.period_id).push(row);
  }
  const eligible = [];
  for (const [periodId, placements] of byPeriod) {
    for (let offset = 0; offset < placements.length; offset += 200) {
      const progress = await loadPlacementProgress(placements.slice(offset, offset + 200), { db, today, periodId, detailed });
      eligible.push(...progress.filter(({ requirements, hours }) =>
        requirements.complete && hours.required > 0 && hours.remaining === 0));
    }
  }
  return eligible;
}

function summary(row) {
  return {
    key: recordKey(row.student_id, row.period_id),
    studentName: row.student_name,
    studentNumber: row.student_number,
    year: row.academic_year,
    uploadedAt: row.uploaded_at,
    submittedAt: row.submitted_at,
    reviewedAt: row.reviewed_at,
    status: row.submission_status,
    complete: true,
  };
}

function savedSummary(row) {
  const { checklist: _checklist, ...record } = row.record_snapshot;
  return { ...record, archivedAt: row.archived_at || row.school_archived_at, retired: row.retired, saved: true };
}

function matchingVersion(saved, current) {
  return saved?.submission_id === current.submission_id &&
    saved.submission_version === current.submission_version;
}

async function initialize() {
  await ensureIntakeSchema();
  await ensureDocumentTypesSchema();
  await ensureRequirementReviewSchema();
}

async function listFinishedRecords(teacherId) {
  await initialize();
  const [completed, saved] = await Promise.all([readCompleted(pool, teacherId), readSaved(pool, teacherId)]);
  const savedByKey = new Map(saved.map((row) => [recordKey(row.student_id, row.immersion_period_id), row]));
  const finished = completed.filter((row) => {
    const savedRecord = savedByKey.get(recordKey(row.student_id, row.period_id));
    return !savedRecord?.archived_at || !matchingVersion(savedRecord, row);
  }).map((row) => {
    const previous = savedByKey.get(recordKey(row.student_id, row.period_id));
    const record = previous && matchingVersion(previous, row) ? savedSummary(previous) : summary(row);
    return { ...record, archivable: true };
  });
  const finishedKeys = new Set(finished.map(({ key }) => key));
  for (const row of saved) {
    const record = savedSummary(row);
    if (!row.archived_at && row.restored_at && !row.retired && row.current_period !== row.immersion_period_id &&
      !finishedKeys.has(record.key)) finished.push(record);
  }
  return { finished, archived: saved.filter((row) => row.archived_at || row.school_archived_at).map(savedSummary) };
}

async function captureChecklist(db, submissionId) {
  const { rows } = await db.query(`
    SELECT type.id, type.name, type.input_type, review.status, review.feedback, review.updated_at AS reviewed_at,
      COALESCE(files.documents, '[]'::json) AS documents
    FROM (
      SELECT document_type_id FROM student_requirement_statuses WHERE submission_id = $1
      UNION
      SELECT document_type_id FROM student_documents WHERE submission_id = $1
    ) submitted
    JOIN document_types type ON type.id = submitted.document_type_id
    LEFT JOIN student_requirement_statuses review ON review.submission_id = $1 AND review.document_type_id = type.id
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object('id', doc.id, 'name', doc.original_name) ORDER BY doc.id) AS documents
      FROM student_documents doc WHERE doc.submission_id = $1 AND doc.document_type_id = type.id
    ) files ON true
    ORDER BY type.sort_order, type.name`, [submissionId]);
  return rows;
}

async function describeUnavailable(db, teacherId, key) {
  const { rows: [student] } = await db.query(`
    SELECT concat_ws(' ', student.first_name, student.last_name) AS name, period.academic_year
    FROM students student
    JOIN users account ON account.id = student.user_id
    LEFT JOIN immersion_periods period ON period.id = account.immersion_period_id
    WHERE student.id = split_part($2, ':', 1)::int AND student.archived_at IS NULL
      AND ${teacherReviewScope('student', '$1', 'period.id')}`, [teacherId, key]);
  return student;
}

async function changeFinishedRecords(teacherId, { action, year, keys }) {
  requireThat(['archive', 'restore'].includes(action) && typeof year === 'string' && year.length <= 50 &&
    Array.isArray(keys) && keys.length && new Set(keys).size === keys.length &&
    keys.every((key) => typeof key === 'string' && keyPattern.test(key) &&
      key.split(':').every((id) => Number(id) <= 2147483647)), 'Choose records from one school year.');
  await initialize();
  const db = await pool.connect();
  try {
    // Serialize this teacher's changes before taking a snapshot of eligibility.
    await db.query('SELECT pg_advisory_lock(69, $1::int)', [teacherId]);
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await db.query(`SELECT id FROM immersion_periods
      WHERE id = ANY($1::int[]) ORDER BY id FOR SHARE`, [keys.map((key) => key.split(':')[1])]);
    await db.query(`SELECT submission.id FROM student_requirement_submissions submission
      JOIN students student ON student.id = submission.student_id
      WHERE concat(student.id, ':', submission.immersion_period_id) = ANY($2::text[])
        AND ${teacherReviewScope('student', '$1', 'submission.immersion_period_id')}
      ORDER BY submission.id FOR UPDATE OF submission`, [teacherId, keys]);
    const savedRows = await readSaved(db, teacherId, keys);
    const saved = new Map(savedRows.map((row) => [recordKey(row.student_id, row.immersion_period_id), row]));
    const completed = action === 'archive' ? await readCompleted(db, teacherId, keys) : [];
    const eligible = new Map(completed.map((row) => [recordKey(row.student_id, row.period_id), row]));
    for (const key of keys) {
      const previous = saved.get(key);
      const row = eligible.get(key);
      if (action === 'archive' && row?.academic_year === year) {
        if (previous?.archived_at && matchingVersion(previous, row)) continue;
        const checklist = await captureChecklist(db, row.submission_id);
        await db.query(`
          INSERT INTO teacher_finished_student_records
            (teacher_user_id, student_id, immersion_period_id, submission_id, submission_version, record_snapshot, archived_at)
          VALUES ($1, $2, $3, $4, $5, $6, now())
          ON CONFLICT (teacher_user_id, student_id, immersion_period_id) DO UPDATE
            SET submission_id = EXCLUDED.submission_id, submission_version = EXCLUDED.submission_version,
              record_snapshot = EXCLUDED.record_snapshot, archived_at = now(), restored_at = NULL`,
        [teacherId, row.student_id, row.period_id, row.submission_id, row.submission_version, { ...summary(row), checklist }]);
        continue;
      }
      if (action === 'archive' || !previous || previous.record_snapshot.year !== year) {
        const student = action === 'archive' ? await describeUnavailable(db, teacherId, key) : null;
        const message = !student ? 'A selected record is no longer available.' :
          student.academic_year !== year ? `${student.name} is in a different school year.` :
            `${student.name} no longer meets the completion requirements.`;
        requireThat(false, message, 409);
      }
      requireThat(!previous.retired, 'This historical record is available for review only.', 409);
      if (previous.archived_at) {
        await db.query(`UPDATE teacher_finished_student_records SET archived_at = NULL, restored_at = now()
          WHERE teacher_user_id = $1 AND student_id = $2 AND immersion_period_id = $3`,
        [teacherId, previous.student_id, previous.immersion_period_id]);
      }
    }
    await db.query('COMMIT');
    return { updated: keys.length };
  } catch (error) {
    await db.query('ROLLBACK');
    if (error.code === '40001') throw Object.assign(new Error('The records changed. Refresh the list and try again.'), { status: 409 });
    throw error;
  } finally {
    try { await db.query('SELECT pg_advisory_unlock(69, $1::int)', [teacherId]); }
    finally { db.release(); }
  }
}

async function getSavedRecord(teacherId, key) {
  requireThat(keyPattern.test(key), 'Choose a valid record.');
  await initialize();
  const [row] = await readSaved(pool, teacherId, [key]);
  requireThat(row, 'Record not found.', 404);
  return row;
}

async function readFiles(teacherId, row, documentIds) {
  if (row.retired || !documentIds.length) return [];
  const { rows } = await pool.query(`
      SELECT doc.id, doc.original_name, doc.cloudinary_url, doc.file_path
      FROM student_documents doc
      JOIN students student ON student.id = doc.student_id AND student.archived_at IS NULL
      JOIN student_requirement_submissions submission ON submission.id = doc.submission_id
      WHERE doc.id = ANY($1::int[]) AND doc.submission_id = $2 AND student.id = $3
        AND ${teacherReviewScope('student', '$4', '$5')}
        AND submission.immersion_period_id = $5
        AND NOT EXISTS (SELECT 1 FROM archive_periods WHERE immersion_period_id = $5)`,
    [documentIds, row.submission_id, row.student_id, teacherId, row.immersion_period_id]);
  return rows;
}

async function getFinishedRecord(teacherId, key) {
  const row = await getSavedRecord(teacherId, key);
  const { checklist } = row.record_snapshot;
  const documentIds = checklist.flatMap(({ documents }) => documents.map(({ id }) => id));
  const files = await readFiles(teacherId, row, documentIds);
  const available = new Set(files.filter((file) => file.cloudinary_url || file.file_path).map(({ id }) => id));
  return { ...savedSummary(row), checklist: checklist.map((item) => ({
    ...item, documents: item.documents.map((document) => ({ ...document, available: available.has(document.id) })),
  })) };
}

async function getFinishedRecordFile(teacherId, key, documentId) {
  const id = Number(documentId);
  requireThat(Number.isInteger(id) && id > 0 && id <= 2147483647, 'File not found.', 404);
  const row = await getSavedRecord(teacherId, key);
  const saved = row.record_snapshot.checklist.some(({ documents }) => documents.some((document) => document.id === id));
  requireThat(saved, 'File not found.', 404);
  const [file] = await readFiles(teacherId, row, [id]);
  requireThat(file, 'File not found.', 404);
  return file;
}

module.exports = { listFinishedRecords, changeFinishedRecords, getFinishedRecord, getFinishedRecordFile,
  readCompleted, summarizeFinishedRecord: summary, captureChecklist };
