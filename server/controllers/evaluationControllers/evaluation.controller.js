const pool = require('../../db');
const { createHash } = require('node:crypto');
const { createNotification } = require('../../services/notification.service');
const { getDeploymentAttendance, listDeploymentAttendance } = require('../../services/deploymentAttendance');
const { assertBatchAccess } = require('../../utils/batchAccess');
const { listStudentCompletion } = require('../../services/studentCompletion.service');
const { sendSpreadsheetExport } = require('../../services/spreadsheetExport.service');
const { readPlacementIds } = require('../../utils/immersionBatchAccess');

let schemaReady;

function ensureEvaluationTables() {
  schemaReady ??= initializeEvaluationTables().catch((error) => {
    schemaReady = null;
    throw error;
  });
  return schemaReady;
}

async function initializeEvaluationTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS evaluation_criteria (
      id SERIAL PRIMARY KEY,
      category_name VARCHAR(255) NOT NULL,
      indicators JSONB NOT NULL DEFAULT '[]'::jsonb,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS student_evaluations (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      evaluator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      batch_id INTEGER,
      category_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
      overall_score NUMERIC(4,2),
      overall_percentage NUMERIC(5,2),
      comments TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_student_evaluations_student ON student_evaluations(student_id);
    CREATE INDEX IF NOT EXISTS idx_student_evaluations_evaluator ON student_evaluations(evaluator_id);
    CREATE INDEX IF NOT EXISTS idx_student_evaluations_batch ON student_evaluations(batch_id);

    ALTER TABLE student_evaluations ADD COLUMN IF NOT EXISTS overall_percentage NUMERIC(5,2);
    ALTER TABLE evaluation_criteria ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
    DROP INDEX IF EXISTS idx_evaluation_criteria_category_name;
  `);

  await pool.query(`
    INSERT INTO evaluation_criteria (id, category_name, indicators, sort_order)
    SELECT seed.id, seed.category_name, seed.indicators::jsonb, seed.sort_order FROM (VALUES
      (1, 'Teamwork', '["Works cooperatively with team members","Contributes to team goals","Shares information and resources","Respects team members'' ideas and opinions","Resolves conflicts constructively"]', 1),
      (2, 'Communication', '["Expresses ideas clearly","Listens actively to others","Follows instructions accurately","Asks for clarification when needed"]', 2),
      (3, 'Attendance and Punctuality', '["Arrives on time for work","Attends all scheduled activities","Notifies supervisor of absences promptly"]', 3),
      (4, 'Productivity/Resilience', '["Completes tasks within deadlines","Maintains quality of work under pressure","Adapts to changing priorities","Bounces back from setbacks","Manages time effectively","Handles multiple tasks efficiently"]', 4),
      (5, 'Initiative/Proactivity', '["Seeks out additional responsibilities","Identifies areas for improvement","Takes initiative without being asked","Offers innovative solutions","Demonstrates self-direction","Volunteers for challenging tasks"]', 5),
      (6, 'Judgemental/Decision Making', '["Makes sound decisions","Considers consequences before acting","Seeks guidance when appropriate"]', 6),
      (7, 'Dependability/Reliability', '["Completes assigned tasks consistently","Follows through on commitments","Can be trusted with confidential information","Takes responsibility for actions"]', 7),
      (8, 'Attitude', '["Demonstrates positive outlook","Shows enthusiasm for work","Accepts constructive feedback","Treats others with respect","Maintains professional demeanor"]', 8),
      (9, 'Professionalism', '["Maintains appropriate appearance","Uses professional language","Adheres to company policies","Demonstrates ethical behavior"]', 9)
    ) AS seed(id, category_name, indicators, sort_order)
    WHERE NOT EXISTS (SELECT 1 FROM evaluation_criteria)
    ON CONFLICT (id) DO NOTHING;
  `);
}

async function readCriteria(db, { includeInactive = false } = {}) {
  const { rows } = await db.query(`SELECT id, category_name, indicators, sort_order
    FROM evaluation_criteria ${includeInactive ? '' : 'WHERE is_active'}
    ORDER BY sort_order, id`);
  return rows.map((row) => ({ ...row, indicators: Array.isArray(row.indicators) ? row.indicators : [] }));
}

function criteriaVersion(criteria) {
  return createHash('sha256').update(JSON.stringify(criteria)).digest('hex');
}

const validId = (value) => ['number', 'string'].includes(typeof value) &&
  Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) <= 2147483647;

async function getCriteria(req, res) {
  try {
    await ensureEvaluationTables();
    const criteria = await readCriteria(pool, { includeInactive: req.user.role === 'student' });
    res.json({ criteria, criteria_version: criteriaVersion(criteria) });
  } catch (err) {
    console.error('getCriteria error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
}

const completionReport = {
  sheetName: 'Student Completion',
  filename: 'student-completion',
  columns: [
    ['Student', 32, (row) => row.student_name],
    ['Student Number', 18, (row) => row.student_number],
    ['Partner Institution', 32, (row) => row.partner_name],
    ['Batch', 26, (row) => row.batch_name],
    ['Deployment', 26, (row) => row.batch_label],
    ['Requirements Status', 22, (row) => row.requirements.complete ? 'Approved' : row.requirements.displayStatus],
    ['Requirements Approved', 24, (row) => row.requirements.approved],
    ['Requirements Total', 20, (row) => row.requirements.total],
    ['Hours Credited', 18, (row) => row.hours.credited],
    ['Hours Required', 18, (row) => row.hours.required || null],
    ['Hours Remaining', 18, (row) => row.hours.required ? row.hours.remaining : null],
    ['Documentation Reviewed', 25, (row) => row.documentation.completed],
    ['Documentation Expected', 25, (row) => row.documentation.total],
    ['Supervisor Evaluation', 22, (row) => row.evaluated ? 'Evaluated' : 'Pending'],
    ['Overall Status', 18, (row) => row.complete ? 'Complete' : 'Incomplete'],
  ],
};

async function getStudentCompletion(req, res) {
  res.set('Cache-Control', 'private, no-store');
  const { format, search = '', status = 'all', partnerId, batchId, coordinatorBatchId, immersionPeriodId } = req.query;
  if (format !== undefined && format !== 'xlsx' && format !== 'csv') {
    return res.status(400).json({ error: 'Choose Excel or CSV as the export format.' });
  }
  if ([partnerId, batchId, coordinatorBatchId].some((id) => id !== undefined && !validId(id)) ||
      (immersionPeriodId !== undefined && immersionPeriodId !== '0' && !validId(immersionPeriodId)) ||
      (format && (typeof search !== 'string' || search.length > 150 || !['all', 'complete', 'incomplete'].includes(status)))) {
    return res.status(400).json({ error: 'Choose valid completion filters.' });
  }
  try {
    await ensureEvaluationTables();
    const result = await listStudentCompletion(req.user, {
      partnerId: partnerId === undefined ? null : Number(partnerId),
      batchId: batchId === undefined ? null : Number(batchId),
      coordinatorBatchId: coordinatorBatchId === undefined ? null : Number(coordinatorBatchId),
      periodId: immersionPeriodId === undefined ? null : Number(immersionPeriodId),
    });
    if (!format) return res.json(result);

    const term = search.trim().toLowerCase();
    const matches = result.students.filter((student) =>
      (status === 'all' || student.complete === (status === 'complete')) &&
      (student.student_name.toLowerCase().includes(term) ||
        String(student.student_number ?? '').toLowerCase().includes(term)));
    return sendSpreadsheetExport(res, completionReport, matches, format);
  } catch (error) {
    console.error('Student completion:', error);
    return res.status(500).json({ error: 'Could not load student completion.' });
  }
}

async function saveCriteria(req, res) {
  let client;
  let inTransaction = false;
  try {
    const { criteria } = req.body || {};
    if (!Array.isArray(criteria) || !criteria.length || criteria.some((item) =>
      typeof item?.category_name !== 'string' || !item.category_name.trim() || item.category_name.trim().length > 255 ||
      !Array.isArray(item.indicators) || !item.indicators.length ||
      item.indicators.some((indicator) => typeof indicator !== 'string' || !indicator.trim()))) {
      return res.status(400).json({ error: 'Enter a name and at least one indicator for every category.' });
    }
    const draft = criteria.map((item) => ({
      id: validId(item.id) ? Number(item.id) : null,
      category_name: item.category_name.trim(),
      indicators: item.indicators.map((indicator) => indicator.trim()),
    }));
    const ids = draft.flatMap(({ id }) => id ? [id] : []);
    if (new Set(ids).size !== ids.length ||
        new Set(draft.map(({ category_name }) => category_name.toLowerCase())).size !== draft.length) {
      return res.status(400).json({ error: 'Each category must have a unique name.' });
    }

    await ensureEvaluationTables();
    client = await pool.connect();
    await client.query('BEGIN');
    inTransaction = true;
    await client.query('LOCK TABLE evaluation_criteria IN SHARE ROW EXCLUSIVE MODE');
    const current = await readCriteria(client);
    if (req.body.criteriaVersion && req.body.criteriaVersion !== criteriaVersion(current)) {
      return res.status(409).json({ error: 'The grading criteria changed. Reload them before saving.' });
    }
    await client.query('UPDATE evaluation_criteria SET is_active = false WHERE is_active AND NOT (id = ANY($1::int[]))', [ids]);
    if (draft.some(({ id }) => id === null)) {
      await client.query(`SELECT setval(pg_get_serial_sequence('evaluation_criteria', 'id'),
        GREATEST(COALESCE(MAX(id), 1), nextval(pg_get_serial_sequence('evaluation_criteria', 'id'))))
        FROM evaluation_criteria`);
    }
    for (const [index, category] of draft.entries()) {
      const values = [category.category_name, JSON.stringify(category.indicators), index + 1];
      if (category.id) {
        const updated = await client.query(`UPDATE evaluation_criteria SET category_name = $1, indicators = $2::jsonb,
          sort_order = $3, is_active = true, updated_at = CURRENT_TIMESTAMP WHERE id = $4`, [...values, category.id]);
        if (!updated.rowCount) return res.status(409).json({ error: 'A grading category changed. Reload before saving.' });
      } else {
        await client.query(`INSERT INTO evaluation_criteria (category_name, indicators, sort_order)
          VALUES ($1, $2::jsonb, $3)`, values);
      }
    }

    const saved = await readCriteria(client);
    await client.query('COMMIT');
    inTransaction = false;
    res.json({ message: 'Criteria saved.', criteria: saved, criteria_version: criteriaVersion(saved) });
  } catch (err) {
    console.error('saveCriteria error:', err);
    res.status(500).json({ error: 'Server error.' });
  } finally {
    if (inTransaction) await client.query('ROLLBACK').catch(() => {});
    client?.release();
  }
}

function computeScores(criteria, categoryScores) {
  let totalWeighted = 0;
  let totalCounted = 0;

  const scores = criteria.map((cat) => {
    const catData = categoryScores[String(cat.id)] || {};
    const indicators = cat.indicators || [];
    const ratings = catData.indicators || [];
    const sum = ratings.reduce((total, rating) => total + Number(rating), 0);
    const counted = indicators.length;
    const categoryScore = counted > 0 ? sum / counted : 0;

    if (counted > 0) {
      totalWeighted += sum;
      totalCounted += counted;
    }

    return {
      category_id: cat.id,
      category_name: cat.category_name,
      indicator_labels: indicators,
      ratings,
      category_score: counted > 0 ? Math.round(categoryScore * 100) / 100 : 0,
      category_percentage: counted > 0 ? Math.round((categoryScore / 5) * 10000) / 100 : 0,
      counted,
    };
  });

  const rawOverall = totalCounted > 0 ? totalWeighted / totalCounted : 0;
  const overallScore = Math.round(rawOverall * 100) / 100;
  const overallPercentage = totalCounted > 0 ? Math.round((rawOverall / 5) * 10000) / 100 : 0;

  return { category_scores: scores, overall_score: overallScore, overall_percentage: overallPercentage };
}

async function submitEvaluation(req, res) {
  res.set('Cache-Control', 'private, no-store');
  let client;
  let inTransaction = false;
  try {
    const { studentId, batchId, partnerInstitutionId, categoryScores, comments, evaluationVersion } = req.body || {};
    if (!validId(studentId) || !validId(batchId) ||
        (partnerInstitutionId != null && !validId(partnerInstitutionId)) ||
        !categoryScores || typeof categoryScores !== 'object' || Array.isArray(categoryScores) ||
        (comments != null && typeof comments !== 'string')) {
      return res.status(400).json({ error: 'Choose a student and provide valid evaluation ratings.' });
    }
    await ensureEvaluationTables();
    client = await pool.connect();
    await client.query('BEGIN');
    inTransaction = true;
    await client.query('SELECT id FROM students WHERE id = $1 FOR UPDATE', [studentId]);
    const placement = await getDeploymentAttendance(client, studentId, req.user.id, batchId ?? null, partnerInstitutionId ?? null);
    if (!placement) return res.status(403).json({ error: 'This student is not assigned to your deployment.' });
    if (!Number.isFinite(placement.required_attendance_days) || placement.required_attendance_days <= 0) {
      return res.status(409).json({ error: 'An agreed attendance schedule is required before evaluation.' });
    }
    if (placement.attendance_days < placement.required_attendance_days) {
      return res.status(400).json({ error: `Complete ${placement.required_attendance_days} agreed workdays before evaluation. Recorded days: ${placement.attendance_days}.` });
    }

    await client.query('LOCK TABLE evaluation_criteria IN SHARE MODE');
    const criteria = await readCriteria(client);
    if (req.body.criteriaVersion !== criteriaVersion(criteria)) {
      return res.status(409).json({ code: 'CRITERIA_CHANGED', error: 'The grading criteria changed. Reload before submitting.' });
    }
    const validRating = (rating) =>
      (['number', 'string'].includes(typeof rating) && /^[1-5]$/.test(String(rating)));
    if (!criteria.some((category) => category.indicators.length) || Object.keys(categoryScores).length !== criteria.length || criteria.some((category) => {
      const ratings = categoryScores[category.id]?.indicators;
      return !Array.isArray(ratings) || ratings.length !== category.indicators.length || !ratings.every(validRating);
    })) {
      return res.status(400).json({ error: 'Rate every indicator using 1–5 stars.' });
    }

    const { category_scores, overall_score, overall_percentage } = computeScores(criteria, categoryScores);
    const { rows: [existing] } = await client.query(
      `SELECT id, COALESCE(updated_at::text, created_at::text, id::text) AS evaluation_version
       FROM student_evaluations WHERE student_id = $1 AND evaluator_id = $2 AND batch_id = $3 ORDER BY id DESC LIMIT 1`,
      [studentId, req.user.id, placement.batch_id]
    );
    if ((existing?.evaluation_version ?? null) !== (evaluationVersion ?? null)) {
      return res.status(409).json({ code: 'EVALUATION_CHANGED', error: 'This evaluation was updated elsewhere. Reload it before saving.' });
    }

    let result;
    if (existing) {
      result = await client.query(
        `UPDATE student_evaluations
         SET batch_id = $1, category_scores = $2::jsonb, overall_score = $3, overall_percentage = $4, comments = $5, updated_at = clock_timestamp()
         WHERE id = $6
         RETURNING *, updated_at::text AS evaluation_version`,
        [placement.batch_id, JSON.stringify(category_scores), overall_score, overall_percentage, comments?.trim() || null, existing.id]
      );
    } else {
      result = await client.query(
        `INSERT INTO student_evaluations (student_id, evaluator_id, batch_id, category_scores, overall_score, overall_percentage, comments)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
         RETURNING *, updated_at::text AS evaluation_version`,
        [studentId, req.user.id, placement.batch_id, JSON.stringify(category_scores), overall_score, overall_percentage, comments?.trim() || null]
      );
    }

    await client.query('COMMIT');
    inTransaction = false;
    void createNotification({
      userId: placement.user_id,
      title: existing ? 'Evaluation updated' : 'Evaluation submitted',
      message: 'Your work immersion evaluation is now available to review.',
      type: 'evaluation',
      category: 'evaluation',
      priority: 'high',
      actionUrl: '/dashboard/student/post-immersion/evaluation',
      relatedUserId: req.user.id,
      entityType: 'student_evaluation',
      entityId: result.rows[0].id,
      eventKey: `evaluation:${result.rows[0].id}:${result.rows[0].updated_at}`,
    }).catch((err) => console.error('Evaluation notification failed:', err.message));

    res.status(existing ? 200 : 201).json({ evaluation: result.rows[0] });
  } catch (err) {
    console.error('submitEvaluation error:', err);
    res.status(500).json({ error: 'Server error.' });
  } finally {
    if (inTransaction) await client.query('ROLLBACK').catch(() => {});
    client?.release();
  }
}

async function getStudentEvaluation(req, res) {
  res.set('Cache-Control', 'private, no-store');
  try {
    await ensureEvaluationTables();
    const { studentId } = req.params;
    const { batchId } = req.query;
    if (!validId(studentId) || ((batchId != null || req.user.role !== 'admin') && !validId(batchId))) {
      return res.status(400).json({ error: 'Invalid deployment or student.' });
    }
    if (batchId && req.user.role !== 'admin') {
      const gate = await assertBatchAccess(req.user, batchId);
      if (!gate.ok) return res.status(gate.denied.status).json({ error: gate.denied.error });
      const { rowCount } = await pool.query(
        'SELECT 1 FROM teacher_batch_students WHERE teacher_batch_id = $1 AND student_id = $2', [batchId, studentId]
      );
      if (!rowCount) return res.status(404).json({ error: 'Student not found in this deployment.' });
    }
    const result = await pool.query(
      `SELECT se.*, COALESCE(se.updated_at::text, se.created_at::text, se.id::text) AS evaluation_version,
              u.email AS evaluator_email,
              s.first_name, s.last_name, s.student_number, s.grade_level, s.track_strand
       FROM student_evaluations se
       JOIN users u ON u.id = se.evaluator_id
       LEFT JOIN supervisors sv ON sv.user_id = se.evaluator_id
       JOIN students s ON s.id = se.student_id
       WHERE se.student_id = $1 AND ($2::int IS NULL OR se.batch_id = $2)
         AND ($3::int IS NULL OR se.evaluator_id = $3)
       ORDER BY se.created_at DESC, se.id DESC
       LIMIT 1`,
      [studentId, batchId || null, req.user.role === 'supervisor' ? req.user.id : null]
    );
    if (!result.rows.length) {
      return res.json({ evaluation: null });
    }
    res.json({ evaluation: result.rows[0] });
  } catch (err) {
    console.error('getStudentEvaluation error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
}

async function listBatchEvaluations(req, res) {
  res.set('Cache-Control', 'private, no-store');
  try {
    await ensureEvaluationTables();
    const { batchId } = req.params;
    if (!validId(batchId)) return res.status(400).json({ error: 'Invalid deployment.' });
    if (req.user.role !== 'admin') {
      const gate = await assertBatchAccess(req.user, batchId);
      if (!gate.ok) return res.status(gate.denied.status).json({ error: gate.denied.error });
    }
    const result = await pool.query(
      `SELECT se.*, s.first_name, s.last_name, s.student_number, s.grade_level, s.track_strand, u.email
       FROM student_evaluations se
       JOIN students s ON s.id = se.student_id
       JOIN users u ON u.id = s.user_id
       WHERE se.batch_id = $1
       ORDER BY s.last_name ASC, s.first_name ASC`,
      [batchId]
    );
    res.json({ evaluations: result.rows });
  } catch (err) {
    console.error('listBatchEvaluations error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
}

async function listMyStudents(req, res) {
  res.set('Cache-Control', 'private, no-store');
  try {
    await ensureEvaluationTables();
    const supervisorUserId = req.user.id;
    const placements = await listDeploymentAttendance(pool, { supervisorId: supervisorUserId });
    const batchIds = [...new Set(placements.map(({ batch_id }) => batch_id))];
    const { rows } = await pool.query(`SELECT DISTINCT ON (batch_id, student_id)
      id, batch_id, student_id, overall_score, overall_percentage, created_at, updated_at
      FROM student_evaluations WHERE evaluator_id = $1 AND batch_id = ANY($2::int[])
      ORDER BY batch_id, student_id, id DESC`, [supervisorUserId, batchIds]);
    const evaluations = new Map(rows.map((row) => [`${row.batch_id}:${row.student_id}`, row]));
    const students = placements.map(({ confirmed_schedule, ...student }) => ({
      ...student, evaluation: evaluations.get(`${student.batch_id}:${student.student_id}`) || null,
    })).sort((a, b) => a.partner_institution_name.localeCompare(b.partner_institution_name) ||
      a.last_name.localeCompare(b.last_name) || a.first_name.localeCompare(b.first_name));
    res.json({ students });
  } catch (err) {
    console.error('listMyStudents error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
}

async function getMyEvaluation(req, res) {
  res.set('Cache-Control', 'private, no-store');
  try {
    await ensureEvaluationTables();
    const studentUserId = req.user.id;

    const studentResult = await pool.query(
      'SELECT id FROM students WHERE user_id = $1 LIMIT 1',
      [studentUserId]
    );
    if (!studentResult.rows.length) {
      return res.status(404).json({ error: 'Student profile not found.' });
    }
    const studentId = studentResult.rows[0].id;

    const result = await pool.query(
      `SELECT se.*, u.email AS evaluator_email,
              sv.first_name AS evaluator_first_name,
              sv.last_name AS evaluator_last_name,
              s.first_name, s.last_name, s.student_number, s.grade_level, s.track_strand,
              pi.id AS partner_institution_id, pi.name AS partner_institution_name
       FROM student_evaluations se
       JOIN users u ON u.id = se.evaluator_id
       LEFT JOIN supervisors sv ON sv.user_id = se.evaluator_id
       JOIN students s ON s.id = se.student_id
       LEFT JOIN deployment_requests dr ON dr.teacher_batch_id = se.batch_id
         AND dr.workflow_version = 2 AND dr.supervisor_id = se.evaluator_id
       LEFT JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
       WHERE se.student_id = $1
         AND (se.overall_score IS NOT NULL OR se.overall_percentage IS NOT NULL)
         AND (se.batch_id IS NULL OR EXISTS (
           SELECT 1 FROM teacher_batch_students tbs
           WHERE tbs.student_id = se.student_id AND tbs.teacher_batch_id = se.batch_id
         ))
       ORDER BY se.created_at DESC, se.id DESC`,
      [studentId]
    );
    const currentId = res.locals.studentJourney.evaluation.id;
    res.json({ evaluation: result.rows.find((row) => row.id === currentId) || null, evaluations: result.rows });
  } catch (err) {
    console.error('getMyEvaluation error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
}

async function getTeacherBatchEvaluations(req, res) {
  res.set('Cache-Control', 'private, no-store');
  try {
    const placements = readPlacementIds(req.query.placementIds);
    await ensureEvaluationTables();
    const teacherUserId = req.user.id;

    const teacherResult = await pool.query(
      'SELECT id FROM teachers WHERE user_id = $1 LIMIT 1',
      [teacherUserId]
    );
    if (!teacherResult.rows.length) {
      return res.status(404).json({ error: 'Teacher profile not found.' });
    }
    const teacherId = teacherResult.rows[0].id;

    // Evaluation criteria (category names + their indicators) so the teacher
    // dashboard can show a per-criterion breakdown for each student.
    const criteria = await readCriteria(pool, { includeInactive: true });

    const batchesResult = await pool.query(
      `SELECT tb.id AS batch_id, tb.batch_label, tb.supervisor_id,
              pi.id AS partner_institution_id, pi.name AS partner_institution_name,
              sv.first_name AS supervisor_first_name, sv.last_name AS supervisor_last_name
       FROM teacher_batches tb
       JOIN supervisors sv ON sv.user_id = tb.supervisor_id
       JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2 AND dr.status = 'approved'
       JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
       WHERE tb.archived_at IS NULL AND (tb.teacher_id = $1 OR EXISTS (
         SELECT 1 FROM partner_deployment_teachers link WHERE link.deployment_request_id = dr.id AND link.teacher_id = $1
       ))
       AND ($2::int[] IS NULL OR tb.id = ANY($2::int[]))
       ORDER BY pi.name, tb.id DESC`,
      [teacherId, placements]
    );

    const { rows: roster } = await pool.query(`
      SELECT tbs.teacher_batch_id, s.id AS student_id, s.user_id, s.first_name, s.last_name,
        s.student_number, s.grade_level, s.track_strand, u.email, evaluation.record AS evaluation
      FROM teacher_batch_students tbs
      JOIN teacher_batches tb ON tb.id = tbs.teacher_batch_id
      JOIN students s ON s.id = tbs.student_id AND s.archived_at IS NULL
      JOIN users u ON u.id = s.user_id
      LEFT JOIN LATERAL (
        SELECT json_build_object('id', se.id, 'overall_score', se.overall_score,
          'overall_percentage', se.overall_percentage, 'created_at', se.created_at, 'updated_at', se.updated_at,
          'comments', se.comments, 'category_scores', se.category_scores, 'evaluator_email', evaluator.email) AS record
        FROM student_evaluations se JOIN users evaluator ON evaluator.id = se.evaluator_id
        WHERE se.student_id = s.id AND (se.batch_id = tb.id OR (
          se.batch_id IS NULL AND se.evaluator_id = tb.supervisor_id AND NOT EXISTS (
            SELECT 1 FROM teacher_batch_students other WHERE other.student_id = s.id AND other.teacher_batch_id <> tb.id
          )
        ))
        ORDER BY (se.batch_id IS NOT NULL) DESC, se.updated_at DESC NULLS LAST, se.created_at DESC, se.id DESC
        LIMIT 1
      ) evaluation ON TRUE
      WHERE tbs.teacher_batch_id = ANY($1::int[]) AND tbs.deployment_ended_on IS NULL
      ORDER BY s.last_name, s.first_name, s.id`, [batchesResult.rows.map(({ batch_id }) => batch_id)]);
    const byBatch = new Map();
    for (const { teacher_batch_id: batchId, ...student } of roster) {
      if (!byBatch.has(batchId)) byBatch.set(batchId, []);
      byBatch.get(batchId).push(student);
    }
    const grouped = [];
    for (const batch of batchesResult.rows) {
      grouped.push({
        batch_id: batch.batch_id,
        batch_label: batch.batch_label,
        partner_institution_id: batch.partner_institution_id,
        partner_institution_name: batch.partner_institution_name,
        supervisor_id: batch.supervisor_id,
        supervisor_name: `${batch.supervisor_first_name || ''} ${batch.supervisor_last_name || ''}`.trim() || 'Supervisor',
        students: byBatch.get(batch.batch_id) ?? [],
      });
    }

    res.json({ groups: grouped, criteria });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error('getTeacherBatchEvaluations error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
}

module.exports = {
  getCriteria,
  getStudentCompletion,
  saveCriteria,
  submitEvaluation,
  getStudentEvaluation,
  getMyEvaluation,
  listBatchEvaluations,
  listMyStudents,
  getTeacherBatchEvaluations,
};
