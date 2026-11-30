const pool = require('../db');
const { getStudentSchedules } = require('../controllers/teacherControllers/immersionSchedule.controller');
const { nowInManilaDateOnly } = require('../utils/manilaDate');
const { HOURS_PER_IMMERSION_DAY } = require('../utils/immersionDays');
const { attendanceCredit, makeupHoursToSchedule, roundHours } = require('./studentPlacementHours');
const { ensureCertificateSchema } = require('./certificateSchema');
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

async function getRequirementProgress(userIds, { includeChecklist = false, db = pool, periodId = null } = {}) {
  if (!userIds.length) return new Map();
  await ensureRequirementReviewSchema();
  const documentTypes = getActiveDocumentTypes(db);
  if (db !== pool) await documentTypes;
  const [types, result] = await Promise.all([
    documentTypes,
    db.query(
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
       LEFT JOIN users account ON account.id = requested.user_id
       LEFT JOIN LATERAL (
         SELECT id, status, submitted_at FROM student_requirement_submissions
         WHERE student_id = s.id AND immersion_period_id IS NOT DISTINCT FROM COALESCE($2::int, account.immersion_period_id)
       ) ss ON TRUE`,
      [userIds, periodId]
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
    const doc = day.date <= today ? docsByDay.get(key(day)) : null;
    const appealStatuses = day.date <= today ? appealsByDay.get(key(day)) || [] : [];
    const { check_in_time: timeIn, check_out_time: timeOut } = row || {};
    const { validated, elapsed } = attendanceCredit(row, appealStatuses.includes('approved'), day.scheduledHours, false);
    let attendanceStatus = 'Not Started';
    if (validated) attendanceStatus = 'Completed';
    else if (row?.status === 'excused') attendanceStatus = 'Excused';
    else if (appealStatuses.includes('pending')) attendanceStatus = 'Under Review';
    else if (day.date < today || row?.status === 'absent' || appealStatuses.includes('rejected')) {
      attendanceStatus = 'Needs Revision';
    } else if (timeIn || timeOut) attendanceStatus = 'In Progress';

    let documentationStatus = 'Not Started';
    if (day.date <= today) {
      if (doc?.status === 'graded' || doc?.status === 'reviewed') documentationStatus = 'Completed';
      else if (['rejected', 'needs revision', 'needs_revision'].includes(doc?.status)) documentationStatus = 'Needs Revision';
      else if (doc?.status === 'submitted') documentationStatus = 'Submitted';
      else if (doc?.status === 'pending') documentationStatus = 'Draft';
    }

    return {
      ...day,
      attendance: {
        status: attendanceStatus,
        markedMissed: !validated && (row?.status === 'absent' || row?.status === 'excused'),
        timeIn: timeIn || null,
        timeOut: timeOut || null,
        recordedHours: elapsed,
      },
      documentation: {
        status: documentationStatus,
        canSubmit: day.date <= today && day.acceptsDocumentation !== false && documentationStatus !== 'Completed',
      },
    };
  });
}

function summarizeJourney(requirements, days, policy) {
  const attendanceCompleted = days.filter((day) => day.attendance.status === 'Completed').length;
  const docsCompleted = days.filter((day) => day.documentation.status === 'Completed').length;
  const scheduledHours = days.reduce((sum, day) => sum + day.scheduledHours, 0);
  const recordedHours = days.reduce((sum, day) => sum + day.attendance.recordedHours, 0);
  const individualized = policy.requiredTarget != null;
  const requiredHours = policy.requiredTarget ?? Math.max(scheduledHours, policy.schoolHours || 0);
  const credit = (day) => policy.recordedHoursOnly
    ? (individualized ? Math.min(day.attendance.recordedHours, day.scheduledHours) : day.attendance.recordedHours)
    : (day.attendance.status === 'Completed' ? day.scheduledHours : 0);
  const creditedHours = roundHours(days.reduce((sum, day) => sum + credit(day), 0));
  const remainingHours = Math.max(0, roundHours(requiredHours - creditedHours));
  const today = policy.today ?? nowInManilaDateOnly();
  const canStillEarnHours = (day) => day.date >= today && !day.attendance.markedMissed && day.attendance.status !== 'Completed';
  const upcoming = days.filter(canStillEarnHours);
  const expectedDocumentation = individualized
    ? days.filter((day) => credit(day) > 0 || canStillEarnHours(day))
    : days;
  const expectedDocumentationDays = new Set(expectedDocumentation);
  const hoursOf = (workdays) => roundHours(workdays.reduce((sum, day) => sum + day.scheduledHours, 0));
  const missedDays = days.filter((day) => day.attendance.markedMissed || day.date < today && day.attendance.status !== 'Completed');
  const missedHours = hoursOf(missedDays);
  const makeupDays = upcoming.filter((day) => day.isMakeup);
  const scheduledMakeupHours = hoursOf(makeupDays);
  const regularHoursAhead = hoursOf(upcoming.filter((day) => !day.isMakeup));
  const creditedMakeupHours = days.reduce((sum, day) => sum + (day.isMakeup ? credit(day) : 0), 0);
  const unscheduledMakeupHours = makeupHoursToSchedule(remainingHours - regularHoursAhead - scheduledMakeupHours,
    hoursOf(missedDays.filter((day) => !day.isMakeup)), scheduledMakeupHours + creditedMakeupHours);
  const tasksComplete = individualized
    ? days.every((day) => credit(day) <= 0 || day.documentation.status === 'Completed')
    : attendanceCompleted === days.length && docsCompleted === days.length;
  const immersionComplete = requirements.complete && days.length > 0 && tasksComplete && creditedHours >= requiredHours;
  const postUnlocked = immersionComplete && (!policy.evaluationBeforePost || policy.evaluated);
  const stages = {
    pre: requirements.complete ? 'completed' : 'active',
    immersion: immersionComplete ? 'completed' : requirements.complete && days.length > 0 ? 'active' : 'locked',
    post: postUnlocked ? (policy.evaluated ? 'completed' : 'active') : 'locked',
  };
  const journeyComplete = stages.post === 'completed';
  const completedMissions = requirements.approved + attendanceCompleted + docsCompleted + Number(journeyComplete);
  const totalMissions = requirements.total + days.length * 2 + 1;
  const percent = journeyComplete ? 100 : days.length ? Math.floor(completedMissions / totalMissions * 100) : null;
  const round = roundHours;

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
      acc[depId].credited += credit(day);
      acc[depId].completed_days += 1;
    }
    acc[depId].total_days += 1;
    return acc;
  }, {});

  return {
    asOfDate: today,
    stages,
    requirements,
    days: days.map((day) => ({
      ...day,
      attendance: { ...day.attendance, creditedHours: roundHours(credit(day)) },
      documentation: { ...day.documentation, expected: expectedDocumentationDays.has(day) },
    })),
    completedMissions,
    totalMissions,
    percent,
    attendance: { completed: attendanceCompleted, total: days.length },
    documentation: { completed: docsCompleted, total: days.length },
    expectedDocumentation: {
      completed: expectedDocumentation.filter((day) => day.documentation.status === 'Completed').length,
      total: expectedDocumentation.length,
    },
    hours: {
      required: requiredHours,
      remaining: remainingHours,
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
    makeup: { missedHours, scheduledHours: scheduledMakeupHours, unscheduledHours: unscheduledMakeupHours,
      upcomingDays: makeupDays.map(({ date, scheduledHours }) => ({ date, hours: scheduledHours })) },
    reassignments: policy.reassignments || [],
    evaluation: { available: postUnlocked && Boolean(policy.evaluated), requiredBeforePost: Boolean(policy.evaluationBeforePost),
      id: postUnlocked ? policy.evaluationId ?? null : null },
    certificate: { issued: false, id: null },
    awaitingEvaluation: immersionComplete && !postUnlocked,
  };
}

function selectJourneyWorkdays(schedules, attendance, today) {
  const isActive = (schedule) =>
    !schedule.historical || (schedule.transferred === true && schedule.deployment_ended_on > today);
  const sortedSchedules = [...schedules].sort((a, b) =>
    Number(isActive(b)) - Number(isActive(a)) ||
    new Date(b.assigned_at ?? 0) - new Date(a.assigned_at ?? 0) ||
    b.teacher_batch_id - a.teacher_batch_id);
  const latest = sortedSchedules.find((schedule) =>
    isActive(schedule) && (!schedule.deployment_started_on || schedule.deployment_started_on <= today)) || sortedSchedules[0];
  const journeySchedules = latest?.immersion_period_id == null ? sortedSchedules :
    sortedSchedules.filter((schedule) => schedule.immersion_period_id === latest.immersion_period_id);
  const recordedBatchByDate = new Map(attendance.filter((row) => row.date <= today)
    .map((row) => [row.date, row.teacher_batch_id]));
  const scheduledByDate = new Map();

  for (const schedule of journeySchedules) {
    const dates = schedule.attendance_dates.split(',').filter(Boolean);
    for (const [index, date] of dates.entries()) {
      if (scheduledByDate.has(date) && recordedBatchByDate.get(date) !== schedule.teacher_batch_id) continue;
      scheduledByDate.set(date, {
        date,
        number: schedule.day_numbers?.[date] ?? index + (schedule.first_day_number || 1),
        teacher_batch_id: schedule.teacher_batch_id,
        batchLabel: schedule.batch_label,
        deployment_request_id: schedule.deployment_request_id,
        partner_name: schedule.partner_name,
        partner_institution_id: schedule.partner_institution_id,
        acceptsDocumentation: !schedule.historical || schedule.transferred === true,
        isMakeup: schedule.makeup_dates.includes(date),
        scheduledHours: schedule.day_hours?.[date] ?? (schedule.daily_hours ? Number(schedule.daily_hours) : schedule.duration_type === 'hours'
          ? Math.max(0, Math.min(HOURS_PER_IMMERSION_DAY, schedule.duration_value - index * HOURS_PER_IMMERSION_DAY))
          : HOURS_PER_IMMERSION_DAY),
      });
    }
  }

  return { latest, journeySchedules, workdays: [...scheduledByDate.values()].sort((a, b) => a.date.localeCompare(b.date)) };
}

async function getStudentJourney(userId, preImmersion, { db = pool } = {}) {
  const { studentId, ...requirements } = preImmersion || await getPreImmersion(userId, { db });
  const today = nowInManilaDateOnly();
  const policy = {
    today,
    recordedHoursOnly: process.env.STUDENT_JOURNEY_RECORDED_HOURS_ONLY === 'true',
    evaluationBeforePost: process.env.STUDENT_JOURNEY_EVALUATION_BEFORE_POST === 'true',
  };
  if (!requirements.complete || !studentId) return summarizeJourney(requirements, [], policy);

  const [schedules, attendance, documentation, appeals, school, evaluations, reassignments] = await Promise.all([
    getStudentSchedules(studentId, { includeHistoricalDays: true, today, db }),
    db.query('SELECT teacher_batch_id, date, status, check_in_time, check_out_time FROM student_attendance WHERE student_id = $1', [studentId]),
    db.query('SELECT teacher_batch_id, date, status FROM student_daily_documentation WHERE student_id = $1', [studentId]),
    db.query('SELECT teacher_batch_id, appeal_date AS date, status FROM attendance_appeals WHERE student_id = $1', [studentId]),
    db.query('SELECT required_hours FROM system_settings WHERE id = 1'),
    db.query(
      `SELECT se.id, se.batch_id FROM student_evaluations se
       WHERE se.student_id = $1 AND (se.overall_score IS NOT NULL OR se.overall_percentage IS NOT NULL)
         AND (se.batch_id IS NULL OR EXISTS (
           SELECT 1 FROM teacher_batch_students tbs
           WHERE tbs.student_id = se.student_id AND tbs.teacher_batch_id = se.batch_id
         ))
       ORDER BY se.created_at DESC, se.id DESC`,
      [studentId]
    ),
    db.query(`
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

  const { latest, journeySchedules, workdays } = selectJourneyWorkdays(schedules, attendance.rows, today);
  const individualized = latest?.required_target != null;
  const batchIds = new Set(journeySchedules.map((schedule) => schedule.teacher_batch_id));
  const currentEvaluation = evaluations.rows.find((row) => row.batch_id === latest?.teacher_batch_id)
    ?? (!individualized && latest && evaluations.rows.find((row) => batchIds.has(row.batch_id)
      || (latest.immersion_period_id == null && row.batch_id == null)));
  const days = progressForDays(workdays, attendance.rows, documentation.rows, appeals.rows, today);
  const schoolHours = Math.max(0, ...journeySchedules.map((schedule) =>
    Number(schedule.period_hours ?? school.rows[0]?.required_hours) || 0));

  // Add reassignment info to the journey
  const reassignmentSummary = reassignments.rows.map((r) => ({
    from_partner: r.from_partner_name,
    to_partner: r.to_partner_name,
    verified_hours_carried: r.verified_hours_at_source,
    reassignment_date: r.effective_on || r.reviewed_at,
  }));

  const journey = summarizeJourney(requirements, days, {
    ...policy,
    schoolHours,
    requiredTarget: individualized ? Number(latest.required_target) : null,
    evaluated: Boolean(currentEvaluation),
    evaluationId: currentEvaluation?.id,
    reassignments: reassignmentSummary,
  });
  if (!latest) return journey;
  journey.currentDeploymentId = latest.deployment_request_id;

  await ensureCertificateSchema();
  const { rows: [certificate] } = await db.query(`
    SELECT c.id, c.certificate_number, c.completion_date,
      c.certificate_number LIKE 'CERT-FORCE-%' AS forced,
      COALESCE(c.template_snapshot->>'company_name', pi.name, $5) AS partner_institution_name
    FROM certificates c
    LEFT JOIN partner_institutions pi ON pi.id = c.partner_institution_id
    WHERE c.student_id = $1 AND NULLIF(c.cloudinary_url, '') IS NOT NULL
      AND (c.deployment_request_id = $2 OR (c.deployment_request_id IS NULL AND c.teacher_batch_id = $3))
      AND ($4 OR c.certificate_number LIKE 'CERT-FORCE-%')
    ORDER BY (c.deployment_request_id IS NOT NULL) DESC, c.created_at DESC, c.id DESC LIMIT 1`,
  [studentId, latest.deployment_request_id, latest.teacher_batch_id, journey.stages.post !== 'locked', latest.partner_name]);
  if (certificate) journey.certificate = { issued: true, ...certificate };
  return journey;
}

module.exports = { getPreImmersion, getRequirementProgress, getStudentJourney, progressForDays, summarizeJourney, selectJourneyWorkdays };
