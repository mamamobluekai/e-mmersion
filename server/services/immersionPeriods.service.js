const pool = require('../db');
const { isValidManilaDate, nowInManilaDateOnly, computePeriodStatus } = require('../utils/manilaDate');
const { CREDITABLE_HOURS_PER_DAY, requireThat } = require('./partnerDeploymentPolicy');

const FULL_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAYS = FULL_WEEKDAYS.map((day) => day.slice(0, 3));
const DEFAULT_WORKING_DAYS = 'Mon,Tue,Wed,Thu,Fri';
const PERIOD_FIELDS = ['period_name', 'academic_year', 'semester', 'start_date', 'end_date',
  'required_hours', 'working_days', 'is_active'];

async function getRequiredHours() {
  const { rows: [settings] } = await pool.query('SELECT required_hours FROM system_settings WHERE id = 1');
  return settings?.required_hours || 80;
}

function normalizeWorkingDays(value) {
  if (typeof value !== 'string') return null;
  const days = value.split(',').map((day) => {
    const input = day.trim().toLowerCase();
    return WEEKDAYS.find((option, index) => option.toLowerCase() === input || FULL_WEEKDAYS[index].toLowerCase() === input);
  });
  if (!days.length || days.length > 5 || days.some((day) => !day) || new Set(days).size !== days.length) return null;
  return days.join(',');
}

function hasEnoughWorkdays(period, days, today, requiredHours = null) {
  const requiredDays = (requiredHours || 80) / CREDITABLE_HOURS_PER_DAY;
  const start = period.start_date > today ? period.start_date : today;
  const last = Date.parse(period.end_date + 'T00:00:00Z');
  const configured = new Set(days.split(','));
  let count = 0;
  const day = new Date(start + 'T00:00:00Z');
  for (let offset = 0; offset <= 370 && day.getTime() <= last; offset += 1) {
    if (configured.has(WEEKDAYS[day.getUTCDay()])) count += 1;
    if (count >= requiredDays) return true;
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return false;
}

async function readiness(period, today) {
  if (!period.is_active) return 'This period is inactive.';
  if (period.start_date > period.end_date) return 'The date range is invalid.';
  if (period.end_date < today) return 'This period has ended.';
  const requiredHours = await getRequiredHours();
  if (period.required_hours !== requiredHours) return `Partner deployments require ${requiredHours} hours.`;
  const days = normalizeWorkingDays(period.working_days);
  if (!days) return 'The working days are invalid.';
  if (period.has_overlap) return 'Dates overlap another active period.';
  if (!hasEnoughWorkdays(period, days, today, requiredHours)) return `Fewer than 10 configured workdays remain for ${requiredHours} hours.`;
  return null;
}

async function getImmersionPeriods() {
  const today = nowInManilaDateOnly();
  const { rows } = await pool.query(`
    SELECT ip.*,
      (SELECT count(*)::int FROM teacher_batches WHERE immersion_period_id = ip.id) AS batch_count,
      (SELECT count(*)::int FROM users WHERE immersion_period_id = ip.id) AS account_count,
      (SELECT count(*)::int FROM deployment_requests WHERE immersion_period_id = ip.id) AS deployment_count,
      EXISTS (
        SELECT 1 FROM immersion_periods other
        WHERE other.id <> ip.id AND other.is_active AND other.start_date <= ip.end_date AND other.end_date >= ip.start_date
          AND NOT EXISTS (SELECT 1 FROM archive_periods WHERE immersion_period_id = other.id)
      ) AS has_overlap
    FROM immersion_periods ip
    WHERE NOT EXISTS (SELECT 1 FROM archive_periods WHERE immersion_period_id = ip.id)
    ORDER BY ip.start_date DESC, ip.id DESC`);
  const periodsWithStatus = rows.map((period) => ({
    ...period,
    status: computePeriodStatus(period.start_date, period.end_date, today),
  }));
  const blockers = await Promise.all(periodsWithStatus.map((period) => readiness(period, today)));
  return periodsWithStatus.map((period, i) => ({
    ...period,
    deployment_blocker: blockers[i],
  }));
}

async function validatedPeriod(input, current = null) {
  requireThat(input && typeof input === 'object' && !Array.isArray(input), 'Enter valid immersion period settings.');
  if (input.status !== undefined) requireThat(false, 'Period status is calculated from the school dates.');
  const requiredHours = await getRequiredHours();
  const defaults = current || { required_hours: requiredHours, working_days: DEFAULT_WORKING_DAYS, is_active: true };
  const period = Object.fromEntries(PERIOD_FIELDS.map((key) => [key, input[key] === undefined ? defaults[key] : input[key]]));

  for (const [key, label, length] of [['period_name', 'Period name', 255], ['academic_year', 'Academic year', 50], ['semester', 'Semester', 50]]) {
    requireThat(typeof period[key] === 'string' && period[key].trim() && period[key].length <= length, `Enter a valid ${label.toLowerCase()}.`);
    period[key] = period[key].trim();
  }
  if (!current || input.academic_year !== undefined && input.academic_year !== current.academic_year) {
    const years = /^(\d{4})-(\d{4})$/.exec(period.academic_year);
    requireThat(years && Number(years[1]) + 1 === Number(years[2]), 'Use consecutive years, for example 2026-2027.');
  }
  requireThat(isValidManilaDate(period.start_date) && isValidManilaDate(period.end_date), 'Choose valid start and end dates.');
  if (!current || input.start_date !== undefined || input.end_date !== undefined || period.is_active) {
    requireThat(period.end_date >= period.start_date, 'The end date must be on or after the start date.');
  }
  if (!current || input.required_hours !== undefined || period.is_active) {
    requireThat(Number(period.required_hours) === requiredHours, `Partner deployments require ${requiredHours} hours.`);
    period.required_hours = requiredHours;
  }
  if (!current || input.working_days !== undefined || period.is_active) {
    period.working_days = normalizeWorkingDays(period.working_days);
    requireThat(period.working_days, 'Choose up to five distinct working days, such as Mon,Tue,Wed,Thu,Fri.');
  }
  requireThat(typeof period.is_active === 'boolean', 'Active must be true or false.');
  if (period.is_active && (!current?.is_active || input.start_date !== undefined ||
      input.end_date !== undefined || input.working_days !== undefined)) {
    requireThat(hasEnoughWorkdays(period, period.working_days, period.start_date, requiredHours),
      `The period needs at least 10 configured workdays for ${requiredHours}-hour deployment.`);
  }
  return period;
}

async function assertNoOverlap(client, period, id = null) {
  if (!period.is_active) return;
  const { rows: [overlap] } = await client.query(`
    SELECT period_name FROM immersion_periods
    WHERE is_active AND ($1::int IS NULL OR id <> $1)
      AND start_date <= $3::date AND end_date >= $2::date
      AND NOT EXISTS (SELECT 1 FROM archive_periods WHERE immersion_period_id = immersion_periods.id)
    ORDER BY start_date, id LIMIT 1`, [id, period.start_date, period.end_date]);
  requireThat(!overlap, overlap && `Dates overlap the active period "${overlap.period_name}". Adjust the dates or mark one period inactive.`, 409);
}

async function periodTransaction(run) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(57025)');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function lockPeriod(client, id) {
  const { rows: [period] } = await client.query('SELECT * FROM immersion_periods WHERE id = $1 FOR UPDATE', [id]);
  requireThat(period, 'Immersion period not found.', 404);
  const archive = await client.query('SELECT 1 FROM archive_periods WHERE immersion_period_id = $1', [id]);
  requireThat(!archive.rowCount, 'Archived periods cannot be edited or deleted.', 409);
  return period;
}

async function createImmersionPeriod(input, createdBy) {
  const period = await validatedPeriod(input);
  return periodTransaction(async (client) => {
    await assertNoOverlap(client, period);
    const { rows: [created] } = await client.query(`
      INSERT INTO immersion_periods (${PERIOD_FIELDS.join(', ')}, status, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [...PERIOD_FIELDS.map((key) => period[key]), computePeriodStatus(period.start_date, period.end_date), createdBy]);
    return created;
  });
}

async function updateImmersionPeriod(id, input) {
  return periodTransaction(async (client) => {
    const current = await lockPeriod(client, id);
    const period = await validatedPeriod(input, current);
    await assertNoOverlap(client, period, id);
    const { rows: [updated] } = await client.query(`
      UPDATE immersion_periods SET ${PERIOD_FIELDS.map((key, i) => key + ' = $' + (i + 1)).join(', ')},
        status = $9, updated_at = CURRENT_TIMESTAMP WHERE id = $10 RETURNING *`,
    [...PERIOD_FIELDS.map((key) => period[key]), computePeriodStatus(period.start_date, period.end_date), id]);
    return updated;
  });
}

async function deleteImmersionPeriod(id) {
  return periodTransaction(async (client) => {
    await lockPeriod(client, id);
    const { rows: [linked] } = await client.query(`
      SELECT EXISTS (SELECT 1 FROM users WHERE immersion_period_id = $1)
          OR EXISTS (SELECT 1 FROM teacher_batches WHERE immersion_period_id = $1)
          OR EXISTS (SELECT 1 FROM deployment_requests WHERE immersion_period_id = $1)
          OR EXISTS (SELECT 1 FROM student_requirement_submissions WHERE immersion_period_id = $1) AS has_records`, [id]);
    requireThat(!linked.has_records, 'This period has linked accounts, batches, deployments, or requirements. Archive it after it ends to preserve its history.', 409);
    await client.query('DELETE FROM immersion_periods WHERE id = $1', [id]);
  });
}

module.exports = { getImmersionPeriods, createImmersionPeriod, updateImmersionPeriod, deleteImmersionPeriod };
