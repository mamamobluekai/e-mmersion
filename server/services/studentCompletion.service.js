const pool = require('../db');
const { nowInManilaDateOnly } = require('../utils/manilaDate');
const { loadPlacementProgress } = require('./studentPlacementProgress.service');
const { coordinatorWorkingStudent } = require('../utils/coordinatorArchiveScope');

const assignmentScope = {
  coordinator: 'dr.coordinator_id = $1',
  supervisor: 'dr.supervisor_id = $1 AND tb.supervisor_id = $1',
  teacher: `EXISTS (
    SELECT 1 FROM teachers t WHERE t.user_id = $1
      AND (t.id = tb.teacher_id OR EXISTS (
        SELECT 1 FROM partner_deployment_teachers team
        WHERE team.deployment_request_id = dr.id AND team.teacher_id = t.id
      ))
  )`,
};

async function listStudentCompletion(user, { partnerId = null, batchId = null, coordinatorBatchId = null, periodId = null } = {}) {
  const today = nowInManilaDateOnly();
  const { rows: placements } = await pool.query(`
    WITH assigned AS (
      SELECT s.id AS student_id, s.user_id, s.student_number, tb.id AS batch_id, tb.batch_label,
        concat_ws(' ', s.first_name, NULLIF(s.middle_name, ''), s.last_name, NULLIF(s.suffix, '')) AS student_name,
        pi.id AS partner_id, pi.name AS partner_name, member.assigned_at,
        deployment_batch.id AS coordinator_batch_id,
        COALESCE(dr.immersion_period_id, tb.immersion_period_id) AS period_id,
        COALESCE('BATCH - ' || deployment_batch.batch_number, tb.batch_label) AS batch_name,
        COALESCE(member.deployment_started_on, (dr.confirmed_schedule->>'start')::date) AS starts_on
      FROM deployment_requests dr
      JOIN teacher_batches tb ON tb.id = dr.teacher_batch_id AND tb.archived_at IS NULL
      JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
      JOIN teacher_batch_students member ON member.teacher_batch_id = tb.id
      JOIN students s ON s.id = member.student_id AND s.archived_at IS NULL
      LEFT JOIN coordinator_deployment_batches deployment_batch
        ON deployment_batch.id = dr.coordinator_batch_id AND deployment_batch.coordinator_id = dr.coordinator_id
      WHERE dr.workflow_version = 2 AND dr.status = 'approved' AND ${assignmentScope[user.role]}
        ${user.role === 'coordinator' ? `AND ${coordinatorWorkingStudent('s.id', 'COALESCE(dr.immersion_period_id, tb.immersion_period_id)', '$1')}` : ''}
        AND (member.deployment_ended_on IS NULL OR member.deployment_ended_on > $2::date)
        AND ($4::int IS NULL OR tb.id = $4)
        AND ($5::int IS NULL OR deployment_batch.id = $5)
        AND ($6::int IS NULL OR COALESCE(dr.immersion_period_id, tb.immersion_period_id, 0) = $6)
    ), current_placement AS (
      SELECT DISTINCT ON (student_id${user.role === 'coordinator' ? ', period_id' : ''}) student_id, user_id, student_number, student_name, batch_id, batch_label,
        partner_id, partner_name, coordinator_batch_id, batch_name, period_id
      FROM assigned
      ORDER BY student_id, ${user.role === 'coordinator' ? 'period_id,' : ''} (starts_on > $2::date) NULLS LAST,
        CASE WHEN starts_on > $2::date THEN starts_on END,
        assigned_at DESC, batch_id DESC
    )
    SELECT placement.*, EXISTS (
      SELECT 1 FROM student_evaluations evaluation
      JOIN users evaluator ON evaluator.id = evaluation.evaluator_id AND evaluator.role = 'supervisor'
      WHERE evaluation.student_id = placement.student_id AND evaluation.batch_id = placement.batch_id
        AND (evaluation.overall_score IS NOT NULL OR evaluation.overall_percentage IS NOT NULL)
    ) AS evaluated
    FROM current_placement placement
    WHERE ($3::int IS NULL OR partner_id = $3)
    ORDER BY lower(student_name), student_id
  `, [user.id, today, partnerId, batchId, coordinatorBatchId, periodId]);

  const students = [];
  const batchSize = 200;
  for (let offset = 0; offset < placements.length; offset += batchSize) {
    const progress = await loadPlacementProgress(placements.slice(offset, offset + batchSize), { today, usePlacementPeriod: user.role === 'coordinator' });
    for (const { attendance, ...student } of progress) {
      const hoursComplete = student.hours.required > 0 && student.hours.remaining === 0;
      students.push({
        ...student,
        hoursComplete,
        complete: student.requirements.complete && hoursComplete && student.evaluated,
      });
    }
  }
  return { students };
}

module.exports = { listStudentCompletion };
