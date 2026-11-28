const pool = require('../db');
const { getStudentSchedules } = require('../controllers/teacherControllers/immersionSchedule.controller');
const { nowInManilaDateOnly } = require('../utils/manilaDate');
const { HOURS_PER_IMMERSION_DAY, isDayCompleted } = require('../utils/immersionDays');
const {
  getActiveDocumentTypes,
  ensureRequirementReviewSchema,
  buildRequirementStatuses,
} = require('../controllers/coordinatorControllers/regexes/requirementsHelpers');

function requirementSummary(student, types, includeChecklist) {
  const status = student.submission_status || 'Not started';
  const normalized = status.trim().toLowerCase();
  const approved = types.filter(({ id }) => student.reviews[id] === 'APPROVED').length;
  const complete = normalized === 'approved' && approved === types.length;
  const submitted = Boolean(student.submitted_at) || ['submitted', 'under review', 'resubmitted'].includes(normalized);
  const statusLabels = {
    approved: complete ? 'Completed' : 'Incomplete',
    pending: submitted ? 'Pending review' : 'Not submitted',
    submitted: 'Pending review',
    hold: 'On hold',
  };
  const summary = {
    studentId: student.student_id ?? undefined,
    status,
    displayStatus: Object.hasOwn(statusLabels, normalized) ? statusLabels[normalized] : status,
    total: types.length,
    approved,
    complete,
  };

  if (includeChecklist) {
    summary.checklist = buildRequirementStatuses(types, student.profile, student.uploaded_type_ids)
      .map(({ id, name, completed }) => {
        const review = student.reviews[id];
        let itemStatus = review;
        if (!review || review === 'PENDING') {
          itemStatus = !completed ? 'Missing' : submitted ? 'Pending review' : 'Ready to submit';
        }
        return { id, name, status: itemStatus };
      });
  }
  return summary;
}

async function getRequirementProgress(userIds, { includeChecklist = false } = {}) {
  if (!userIds.length) return new Map();
  await ensureRequirementReviewSchema();
  const [types, result] = await Promise.all([
    getActiveDocumentTypes(pool),
    pool.query(
      `SELECT requested.user_id, s.id AS student_id, ss.status AS submission_status, ss.submitted_at,
              ${includeChecklist ? `to_jsonb(s) AS profile,
              ARRAY(SELECT DISTINCT d.document_type_id FROM student_documents d WHERE d.submission_id = ss.id) AS uploaded_type_ids,` : ''}
              COALESCE(
                (SELECT jsonb_object_agg(rs.document_type_id, rs.status)
                 FROM student_requirement_statuses rs WHERE rs.submission_id = ss.id),
                '{}'::jsonb
              ) AS reviews
       FROM unnest($1::int[]) AS requested(user_id)
       LEFT JOIN students s ON s.user_id = requested.user_id
       LEFT JOIN LATERAL (
         SELECT id, status, submitted_at FROM student_requirement_submissions
         WHERE student_id = s.id ORDER BY created_at DESC, id DESC LIMIT 1
       ) ss ON TRUE`,
      [userIds]
    ),
  ]);
  return new Map(result.rows.map((student) => [student.user_id, requirementSummary(student, types, includeChecklist)]));
}

async function getPreImmersion(userId, options) {
  const id = Number(userId);
  return (await getRequirementProgress([id], options)).get(id);
}

function progressForDays(schedule, attendance, documentation, appeals, today) {
  const key = (row) => `${row.teacher_batch_id}:${row.date}`;
  const attendanceByDay = new Map(attendance.map((row) => [key(row), row]));
  const docsByDay = new Map(documentation.map((row) => [key(row), row]));
  const appealsByDay = new Map();
  for (const appeal of appeals) {
    const day = key(appeal);
    const statuses = appealsByDay.get(day) || [];
    statuses.push(appeal.status);
    appealsByDay.set(day, statuses);
  }

  return schedule.map((day) => {
    const row = day.date <= today ? attendanceByDay.get(key(day)) : null;
    const doc = docsByDay.get(key(day));
    const appealStatuses = day.date <= today ? appealsByDay.get(key(day)) || [] : [];
    const { check_in_time: timeIn, check_out_time: timeOut } = row || {};
    const workedMilliseconds = timeIn && timeOut ? new Date(timeOut) - new Date(timeIn) : 0;
    const validated = day.date <= today && (
      row?.status === 'present' ||
      (row?.status !== 'absent' && isDayCompleted(row) && workedMilliseconds > 0) ||
      (row && row.status !== 'absent' && appealStatuses.includes('approved'))
    );
    let attendanceStatus = 'Not Started';
    if (validated) attendanceStatus = 'Completed';
    else if (appealStatuses.includes('pending')) attendanceStatus = 'Under Review';
    else if (day.date < today || row?.status === 'absent' || appealStatuses.includes('rejected')) {
      attendanceStatus = 'Needs Revision';
    } else if (timeIn || timeOut) attendanceStatus = 'In Progress';

    let documentationStatus = 'Not Started';
    if (day.date <= today) {
      if (doc?.status === 'graded' || doc?.status === 'reviewed') documentationStatus = 'Completed';
      else if (['rejected', 'needs revision', 'needs_revision'].includes(doc?.status)) documentationStatus = 'Needs Revision';
      else if (doc?.status === 'submitted') documentationStatus = 'Submitted';
      else if (doc?.status === 'pending') documentationStatus = 'Under Review';
    }

    return {
      ...day,
      attendance: {
        status: attendanceStatus,
        timeIn: timeIn || null,
        timeOut: timeOut || null,
        recordedHours: validated ? Math.max(0, workedMilliseconds) / 3600000 : 0,
      },
      documentation: { status: documentationStatus },
    };
  });
}

function summarizeJourney(requirements, days, policy) {
  const attendanceCompleted = days.filter((day) => day.attendance.status === 'Completed').length;
  const docsCompleted = days.filter((day) => day.documentation.status === 'Completed').length;
  const scheduledHours = days.reduce((sum, day) => sum + day.scheduledHours, 0);
  const recordedHours = days.reduce((sum, day) => sum + day.attendance.recordedHours, 0);
  const requiredHours = Math.max(scheduledHours, policy.schoolHours || 0);
  const creditedHours = policy.recordedHoursOnly ? recordedHours : days.reduce(
    (sum, day) => sum + (day.attendance.status === 'Completed' ? day.scheduledHours : 0), 0
  );
  const immersionComplete = requirements.complete && days.length > 0 &&
    attendanceCompleted === days.length && docsCompleted === days.length &&
    creditedHours >= requiredHours;
  const postUnlocked = immersionComplete && (!policy.evaluationBeforePost || policy.evaluated);
  const stages = {
    pre: requirements.complete ? 'completed' : 'active',
    immersion: postUnlocked ? 'completed' : requirements.complete && days.length > 0 ? 'active' : 'locked',
    post: postUnlocked ? (policy.evaluated ? 'completed' : 'active') : 'locked',
  };
  const completedMissions = requirements.approved + attendanceCompleted + docsCompleted + Number(postUnlocked && policy.evaluated);
  const totalMissions = requirements.total + days.length * 2 + 1;
  const round = (hours) => Math.round(hours * 100) / 100;

  // Group hours by deployment/partner institution
  const hoursByDeployment = days.reduce((acc, day) => {
    const depId = day.deployment_request_id || 'unknown';
    if (!acc[depId]) {
      acc[depId] = {
        deployment_request_id: depId,
        partner_name: day.partner_name || 'Unknown Partner',
        scheduled: 0,
        recorded: 0,
        credited: 0,
        completed_days: 0,
        total_days: 0,
      };
    }
    acc[depId].scheduled += day.scheduledHours || 0;
    acc[depId].recorded += day.attendance.recordedHours || 0;
    if (day.attendance.status === 'Completed') {
      acc[depId].credited += day.scheduledHours || 0;
      acc[depId].completed_days += 1;
    }
    acc[depId].total_days += 1;
    return acc;
  }, {});

  return {
    stages,
    requirements,
    days,
    completedMissions,
    totalMissions,
    percent: days.length ? Math.round(completedMissions / totalMissions * 100) : null,
    attendance: { completed: attendanceCompleted, total: days.length },
    documentation: { completed: docsCompleted, total: days.length },
    hours: {
      required: requiredHours,
      scheduled: scheduledHours,
      recorded: round(recordedHours),
      credited: round(creditedHours),
      recordedOnly: Boolean(policy.recordedHoursOnly),
      byDeployment: Object.values(hoursByDeployment).map((d) => ({
        ...d,
        scheduled: round(d.scheduled),
        recorded: round(d.recorded),
        credited: round(d.credited),
      })),
    },
    evaluation: { available: postUnlocked && Boolean(policy.evaluated), requiredBeforePost: Boolean(policy.evaluationBeforePost) },
    certificate: { issued: postUnlocked && Boolean(policy.certificateIssued) },
    awaitingEvaluation: immersionComplete && !postUnlocked,
  };
}

async function getStudentJourney(userId, preImmersion) {
  const { studentId, ...requirements } = preImmersion || await getPreImmersion(userId);
  const policy = {
    recordedHoursOnly: process.env.STUDENT_JOURNEY_RECORDED_HOURS_ONLY === 'true',
    evaluationBeforePost: process.env.STUDENT_JOURNEY_EVALUATION_BEFORE_POST === 'true',
  };
  if (!requirements.complete || !studentId) return summarizeJourney(requirements, [], policy);

  const [schedules, attendance, documentation, appeals, school, evaluation, certificate, reassignments] = await Promise.all([
    getStudentSchedules(studentId, { includeHistoricalDays: true }),
    pool.query('SELECT teacher_batch_id, date, status, check_in_time, check_out_time FROM student_attendance WHERE student_id = $1', [studentId]),
    pool.query('SELECT teacher_batch_id, date, status FROM student_daily_documentation WHERE student_id = $1', [studentId]),
    pool.query('SELECT teacher_batch_id, appeal_date AS date, status FROM attendance_appeals WHERE student_id = $1', [studentId]),
    pool.query('SELECT required_hours FROM system_settings WHERE id = 1'),
    pool.query(
      `SELECT 1 FROM student_evaluations se
       WHERE se.student_id = $1 AND (se.overall_score IS NOT NULL OR se.overall_percentage IS NOT NULL)
         AND (se.batch_id IS NULL OR EXISTS (
           SELECT 1 FROM teacher_batch_students tbs
           WHERE tbs.student_id = se.student_id AND tbs.teacher_batch_id = se.batch_id
         ))
       LIMIT 1`,
      [studentId]
    ),
    pool.query('SELECT 1 FROM certificates WHERE student_id = $1 AND NULLIF(cloudinary_url, \'\') IS NOT NULL LIMIT 1', [studentId]),
    pool.query(`
      SELECT srr.*, dr_from.partner_institution_id AS from_partner_id, dr_to.partner_institution_id AS to_partner_id,
             pi_from.name AS from_partner_name, pi_to.name AS to_partner_name,
             srr.verified_hours_at_source
      FROM student_reassignment_requests srr
      JOIN deployment_requests dr_from ON dr_from.id = srr.from_deployment_request_id
      JOIN deployment_requests dr_to ON dr_to.id = srr.to_deployment_request_id
      JOIN partner_institutions pi_from ON pi_from.id = dr_from.partner_institution_id
      JOIN partner_institutions pi_to ON pi_to.id = dr_to.partner_institution_id
      WHERE srr.student_id = $1 AND srr.status = 'approved'
      ORDER BY srr.reviewed_at`, [studentId]),
  ]);

  const sortedSchedules = [...schedules].sort((a, b) =>
    Number(b.assigned_at || 0) - Number(a.assigned_at || 0) || b.teacher_batch_id - a.teacher_batch_id);

  // Get deployment info for each schedule to include partner institution details
  const scheduleDeploymentMap = new Map();
  for (const schedule of sortedSchedules) {
    if (schedule.teacher_batch_id) {
      const { rows: [deployment] } = await pool.query(`
        SELECT dr.id AS deployment_request_id, dr.confirmed_schedule, pi.name AS partner_name,
               dr.partner_institution_id
        FROM deployment_requests dr
        JOIN partner_institutions pi ON pi.id = dr.partner_institution_id
        WHERE dr.teacher_batch_id = $1 AND dr.workflow_version = 2 AND dr.status = 'approved'
        LIMIT 1`, [schedule.teacher_batch_id]);
      if (deployment) {
        scheduleDeploymentMap.set(schedule.teacher_batch_id, deployment);
      }
    }
  }

  const scheduleDays = sortedSchedules.flatMap((schedule) => {
    const deployment = scheduleDeploymentMap.get(schedule.teacher_batch_id) || {};
    return schedule.attendance_dates.split(',').filter(Boolean).map((date, index) => ({
      date,
      number: index + (schedule.first_day_number || 1),
      teacher_batch_id: schedule.teacher_batch_id,
      batchLabel: schedule.batch_label,
      deployment_request_id: deployment.deployment_request_id,
      partner_name: deployment.partner_name,
      partner_institution_id: deployment.partner_institution_id,
      scheduledHours: schedule.daily_hours ? Number(schedule.daily_hours) : schedule.duration_type === 'hours'
        ? Math.min(HOURS_PER_IMMERSION_DAY, schedule.duration_value - index * HOURS_PER_IMMERSION_DAY)
        : HOURS_PER_IMMERSION_DAY,
    }));
  });

  const recordedBatchByDate = new Map(attendance.rows.map((row) => [row.date, row.teacher_batch_id]));
  const scheduledByDate = new Map();
  for (const day of scheduleDays) {
    if (!scheduledByDate.has(day.date) || recordedBatchByDate.get(day.date) === day.teacher_batch_id) {
      scheduledByDate.set(day.date, day);
    }
  }

  const days = progressForDays(
    [...scheduledByDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    attendance.rows, documentation.rows, appeals.rows, nowInManilaDateOnly()
  );

  // Calculate school hours from all schedules
  const schoolHours = Math.max(0, ...schedules.map((schedule) =>
    Number(schedule.period_hours ?? school.rows[0]?.required_hours) || 0));

  // Add reassignment info to the journey
  const reassignmentSummary = reassignments.rows.map((r) => ({
    from_partner: r.from_partner_name,
    to_partner: r.to_partner_name,
    verified_hours_carried: r.verified_hours_at_source,
    reassignment_date: r.reviewed_at,
  }));

  return summarizeJourney(requirements, days, {
    ...policy,
    schoolHours,
    evaluated: evaluation.rows.length > 0,
    certificateIssued: certificate.rows.length > 0,
    reassignments: reassignmentSummary,
  });
}

module.exports = { getPreImmersion, getRequirementProgress, getStudentJourney, progressForDays, summarizeJourney };
