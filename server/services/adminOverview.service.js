const pool = require('../db');
const { nowInManilaDateOnly } = require('../utils/manilaDate');

async function getDashboardStats() {
  const { rows: [row] } = await pool.query(`
    SELECT
      count(*) FILTER (WHERE role = 'student')::int AS "totalStudents",
      count(*) FILTER (WHERE role = 'teacher')::int AS "totalTeachers",
      count(*) FILTER (WHERE role = 'supervisor')::int AS "totalSupervisors",
      count(*) FILTER (WHERE role = 'coordinator')::int AS "totalCoordinators",
      (SELECT row_to_json(period)
       FROM (
         SELECT id, period_name AS name, academic_year AS "academicYear", semester,
                CASE WHEN $1::date < start_date THEN 'upcoming'
                     WHEN $1::date > end_date THEN 'completed' ELSE 'ongoing' END AS status
         FROM immersion_periods
         WHERE is_active AND NOT EXISTS (SELECT 1 FROM archive_periods WHERE immersion_period_id = immersion_periods.id)
         ORDER BY ($1::date BETWEEN start_date AND end_date) DESC, start_date DESC, id DESC LIMIT 1
       ) period) AS "activePeriod",
      (SELECT count(*)::int FROM coordinators c JOIN users u ON u.id = c.user_id
       WHERE u.status = 'pending') AS "pendingCoordinators",
      (SELECT count(*)::int FROM student_account_reports
       WHERE status = 'open') AS "openAccountReports",
      (SELECT count(*)::int FROM support_reports
       WHERE status IN ('pending', 'in_progress')) AS "openSupportTickets"
    FROM users`, [nowInManilaDateOnly()]);
  return row;
}

const liveMetrics = `
  live_periods AS (
    SELECT p.id FROM immersion_periods p
    LEFT JOIN archive_periods a ON a.immersion_period_id = p.id
    WHERE a.id IS NULL
  ),
  batches AS (
    SELECT tb.id, p.id AS period_id, tb.teacher_id, tb.coordinator_id, tb.supervisor_id,
           dr.id AS deployment_id, dr.status AS deployment_status, dr.confirmed_schedule
    FROM teacher_batches tb
    LEFT JOIN deployment_requests dr ON dr.teacher_batch_id = tb.id AND dr.workflow_version = 2
    JOIN live_periods p ON p.id = coalesce(dr.immersion_period_id, tb.immersion_period_id)
  ),
  roster AS (
    SELECT b.period_id, m.student_id, m.teacher_batch_id,
           m.deployment_started_on, m.deployment_ended_on
    FROM batches b JOIN teacher_batch_students m ON m.teacher_batch_id = b.id
  ),
  participants AS (
    SELECT u.immersion_period_id AS period_id, u.id AS user_id, u.role
    FROM users u JOIN live_periods p ON p.id = u.immersion_period_id
    WHERE u.role IN ('student', 'teacher', 'supervisor', 'coordinator')
    UNION
    SELECT r.period_id, s.user_id, 'student' FROM roster r JOIN students s ON s.id = r.student_id
    UNION
    SELECT b.period_id, t.user_id, 'teacher' FROM batches b JOIN teachers t ON t.id = b.teacher_id
    UNION
    SELECT b.period_id, t.user_id, 'teacher'
    FROM batches b JOIN partner_deployment_teachers dt ON dt.deployment_request_id = b.deployment_id
    JOIN teachers t ON t.id = dt.teacher_id
    UNION
    SELECT b.period_id, c.user_id, 'coordinator' FROM batches b JOIN coordinators c ON c.id = b.coordinator_id
    UNION
    SELECT b.period_id, u.id, 'supervisor' FROM batches b JOIN users u ON u.id = b.supervisor_id
  ),
  headcounts AS (
    SELECT period_id,
           count(*) FILTER (WHERE role = 'student') AS students,
           count(*) FILTER (WHERE role = 'teacher') AS teachers,
           count(*) FILTER (WHERE role = 'supervisor') AS supervisors,
           count(*) FILTER (WHERE role = 'coordinator') AS coordinators
    FROM participants GROUP BY period_id
  ),
  batch_counts AS (
    SELECT period_id, count(*) AS total FROM batches GROUP BY period_id
  ),
  attendance AS (
    SELECT b.period_id, count(*) AS total,
           count(*) FILTER (WHERE sa.status = 'present' OR
             (sa.check_in_time IS NOT NULL AND sa.status IS DISTINCT FROM 'absent')) AS present
    FROM batches b JOIN student_attendance sa ON sa.teacher_batch_id = b.id
    GROUP BY b.period_id
  ),
  published_days AS (
    SELECT DISTINCT b.period_id, b.id AS batch_id, day.value::date AS date
    FROM batches b
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(b.confirmed_schedule->'dates') = 'array'
        THEN b.confirmed_schedule->'dates' ELSE '[]'::jsonb END
    ) day(value)
    WHERE b.deployment_status IN ('approved', 'ongoing', 'completed')
      AND day.value::date < $1::date
  ),
  missing_attendance AS (
    SELECT d.period_id, count(*) FILTER (WHERE sa.id IS NULL) AS missing
    FROM published_days d
    JOIN roster r ON r.teacher_batch_id = d.batch_id
      AND (r.deployment_started_on IS NULL OR r.deployment_started_on <= d.date)
      AND (r.deployment_ended_on IS NULL OR r.deployment_ended_on > d.date)
    LEFT JOIN student_attendance sa ON sa.teacher_batch_id = d.batch_id
      AND sa.student_id = r.student_id AND sa.date = d.date
    GROUP BY d.period_id
  ),
  -- Attribute period-specific submissions to their original period and use
  -- the sole known participant period for older unassigned submissions.
  student_periods AS (
    SELECT s.id AS student_id, coalesce(u.immersion_period_id, min(p.period_id)) AS period_id
    FROM participants p JOIN users u ON u.id = p.user_id
    JOIN students s ON s.user_id = u.id
    WHERE p.role = 'student'
    GROUP BY s.id, u.immersion_period_id
    HAVING u.immersion_period_id IS NOT NULL OR count(*) = 1
  ),
  requirements AS (
    SELECT COALESCE(srs.immersion_period_id, sp.period_id) AS period_id, count(*) AS total,
           count(*) FILTER (WHERE lower(trim(srs.status)) = 'approved') AS approved
    FROM student_periods sp
    JOIN student_requirement_submissions srs ON srs.student_id = sp.student_id
    WHERE srs.submitted_at IS NOT NULL
       OR lower(trim(srs.status)) IN ('approved', 'hold', 'submitted', 'under review',
         'under_review', 'resubmitted', 'rejected', 'needs revision')
    GROUP BY COALESCE(srs.immersion_period_id, sp.period_id)
  ),
  live_metrics AS (
    SELECT p.id AS period_id, jsonb_build_object(
      'students', coalesce(h.students, 0),
      'teachers', coalesce(h.teachers, 0),
      'supervisors', coalesce(h.supervisors, 0),
      'coordinators', coalesce(h.coordinators, 0),
      'batches', coalesce(b.total, 0),
      'attendanceRecords', coalesce(a.total, 0),
      'presentRecords', coalesce(a.present, 0),
      'missingAttendanceRecords', m.missing,
      'requirementSubmissions', coalesce(r.total, 0),
      'requirementsCompleted', coalesce(r.approved, 0)
    ) AS metrics
    FROM live_periods p
    LEFT JOIN headcounts h ON h.period_id = p.id
    LEFT JOIN batch_counts b ON b.period_id = p.id
    LEFT JOIN attendance a ON a.period_id = p.id
    LEFT JOIN missing_attendance m ON m.period_id = p.id
    LEFT JOIN requirements r ON r.period_id = p.id
  )`;

const TOTALS = ['students', 'teachers', 'supervisors', 'coordinators', 'batches', 'attendanceRecords', 'presentRecords'];
const OPTIONAL_TOTALS = ['missingAttendanceRecords', 'requirementSubmissions', 'requirementsCompleted'];

function withRates(metrics) {
  return {
    ...metrics,
    attendanceRate: metrics.attendanceRecords > 0
      ? Math.round(100 * metrics.presentRecords / metrics.attendanceRecords) : null,
    completionRate: metrics.requirementSubmissions > 0
      ? Math.round(100 * metrics.requirementsCompleted / metrics.requirementSubmissions) : null,
  };
}

async function getPeriodAnalytics() {
  const { rows } = await pool.query(`
    WITH ${liveMetrics},
    archived_attendance AS (
      SELECT b.archive_period_id, count(*) FILTER (
        WHERE record.value->>'status' = 'present' OR
          (record.value->>'check_in_time' IS NOT NULL AND record.value->>'status' IS DISTINCT FROM 'absent')
      ) AS present
      FROM archive_teacher_batches b
      JOIN archive_periods a ON a.id = b.archive_period_id AND a.overview_metrics IS NULL
      CROSS JOIN LATERAL jsonb_array_elements(b.attendance_records) record(value)
      GROUP BY b.archive_period_id
    )
    SELECT p.id, p.period_name AS "periodName", p.academic_year AS "academicYear",
           p.semester, p.start_date AS "startDate", p.end_date AS "endDate",
           CASE WHEN a.id IS NOT NULL THEN 'archived'
                WHEN $1::date < p.start_date THEN 'upcoming'
                WHEN $1::date > p.end_date THEN 'completed'
                ELSE 'ongoing' END AS status,
           coalesce(l.metrics, a.overview_metrics, jsonb_build_object(
             'students', a.student_count,
             'teachers', a.teacher_count,
             'supervisors', a.supervisor_count,
             'coordinators', a.coordinator_count,
             'batches', a.batch_count,
             'attendanceRecords', a.attendance_record_count,
             'presentRecords', coalesce(aa.present, 0),
             'missingAttendanceRecords', NULL,
             'requirementSubmissions', NULL,
             'requirementsCompleted', NULL
           )) AS metrics
    FROM immersion_periods p
    LEFT JOIN live_metrics l ON l.period_id = p.id
    LEFT JOIN archive_periods a ON a.immersion_period_id = p.id
    LEFT JOIN archived_attendance aa ON aa.archive_period_id = a.id
    ORDER BY p.start_date, p.id`, [nowInManilaDateOnly()]);

  const periods = rows.map(({ metrics, ...period }) => withRates({ ...period, ...metrics }));
  const grouped = new Map();
  for (const period of periods) {
    const group = grouped.get(period.academicYear) ?? [];
    group.push(period);
    grouped.set(period.academicYear, group);
  }
  const years = [...grouped].map(([academicYear, group]) => {
    const totals = {};
    for (const key of TOTALS) {
      totals[key] = group.reduce((sum, period) => sum + period[key], 0);
    }
    for (const key of OPTIONAL_TOTALS) {
      totals[key] = group.some((period) => period[key] == null)
        ? null : group.reduce((sum, period) => sum + period[key], 0);
    }
    return withRates({ academicYear, periods: group.length, ...totals });
  }).sort((a, b) => a.academicYear.localeCompare(b.academicYear));
  return { periods, years };
}

async function getPeriodMetricsForArchive(client, periodId, today) {
  const { rows: [row] } = await client.query(
    `WITH ${liveMetrics} SELECT metrics FROM live_metrics WHERE period_id = $2`,
    [today, periodId],
  );
  return row.metrics;
}

module.exports = { getDashboardStats, getPeriodAnalytics, getPeriodMetricsForArchive };
