const pool = require('../db');
const { readMaintenance } = require('../middleware/maintenance');
const { TZ, computePeriodStatus } = require('../utils/manilaDate');
const { getImmersionPeriods, createImmersionPeriod, updateImmersionPeriod, deleteImmersionPeriod } = require('./immersionPeriods.service');
const { generateTemporaryPassword } = require('../utils/generatePassword');
const { hashPassword } = require('../utils/hashPassword');
const { NO_PASSWORD_SENTINEL } = require('../utils/passwordPolicy');
const { revokeApprovalTokens } = require('./approvalLink.service');
const { supportsTemporaryActivation } = require('./studentActivation.service');
const { withAccount, endSessions, disconnectSessions } = require('./deviceSessions.service');

async function ensureAdminTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS system_settings (
      id INTEGER PRIMARY KEY DEFAULT 1,
      system_name VARCHAR(255) NOT NULL DEFAULT 'Work Immersion Monitoring System',
      logo_url TEXT,
      school_name VARCHAR(255),
      school_address TEXT,
      academic_year VARCHAR(50),
      semester VARCHAR(50),
      attendance_time_in TIME DEFAULT '08:00',
      attendance_time_out TIME DEFAULT '17:00',
      announcements TEXT,
      maintenance_mode BOOLEAN NOT NULL DEFAULT false,
      maintenance_message TEXT,
      maintenance_started_at TIMESTAMP,
      maintenance_estimated_end TIMESTAMP,
      updated_by INTEGER REFERENCES users(id),
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT one_settings_row CHECK (id = 1)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      action VARCHAR(100) NOT NULL,
      details TEXT,
      ip_address VARCHAR(100),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      type VARCHAR(50) NOT NULL DEFAULT 'info',
      is_read BOOLEAN NOT NULL DEFAULT false,
      action_url TEXT,
      related_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS evaluations (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      evaluator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      evaluation_type VARCHAR(100) NOT NULL,
      rating INTEGER CHECK (rating BETWEEN 1 AND 10),
      comments TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    ALTER TABLE admins ADD COLUMN IF NOT EXISTS photo_url VARCHAR(512);

    INSERT INTO system_settings (id, system_name)
      SELECT 1, 'Work Immersion Monitoring System'
      WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE id = 1);
  `);
}

const userSelect = (staffUpload = false) => `
  SELECT u.id, u.email, u.role, u.status, u.phone, u.created_at, u.updated_at, u.admin_archived_at,
         COALESCE(s.first_name, t.first_name, a.first_name, sup.first_name, c.first_name, '') AS first_name,
         COALESCE(s.last_name, t.last_name, a.last_name, sup.last_name, c.last_name, '')     AS last_name,
         COALESCE(s.student_number, t.employee_id, a.employee_id, sup.employee_id, c.employee_id, '') AS identifier
         ${staffUpload ? `, (u.status = 'pending_activation' OR (u.status IN ('approved', 'active')
           AND u.password IS NOT DISTINCT FROM $1)) AS needs_password_setup` : ''}
  FROM users u
  LEFT JOIN students s        ON u.id = s.user_id       AND u.role = 'student'
  LEFT JOIN teachers t        ON u.id = t.user_id       AND u.role = 'teacher'
  LEFT JOIN admins a          ON u.id = a.user_id       AND u.role = 'admin'
  LEFT JOIN supervisors sup   ON u.id = sup.user_id     AND u.role = 'supervisor'
  LEFT JOIN coordinators c    ON u.id = c.user_id       AND u.role = 'coordinator'
`;

const USER_STATUS_GROUPS = {
  active: ['approved', 'active'],
  pending: ['pending', 'pending_activation'],
  inactive: ['disapproved'],
};

async function getUserDirectorySummary() {
  const { rows } = await pool.query(`
    SELECT role, status, admin_archived_at IS NOT NULL AS archived, count(*)::int AS count
    FROM users GROUP BY role, status, archived`);
  const summary = { total: 0, active: 0, pending: 0, inactive: 0, archived: 0, roles: {} };
  for (const { role, status, archived, count } of rows) {
    if (archived) {
      summary.archived += count;
      continue;
    }
    summary.total += count;
    summary.roles[role] = (summary.roles[role] ?? 0) + count;
    const group = Object.keys(USER_STATUS_GROUPS).find((key) => USER_STATUS_GROUPS[key].includes(status));
    if (group) summary[group] += count;
  }
  return summary;
}

async function getUsers({ search, role, status, statusGroup, staffUpload = false, archived = false, page = 1, limit = 20, exportAll = false }) {
  const filters = [archived ? 'admin_archived_at IS NOT NULL' : 'admin_archived_at IS NULL'];
  const values = [];
  if (staffUpload) {
    values.push(NO_PASSWORD_SENTINEL);
    filters.push("role IN ('teacher', 'coordinator')");
    if (!statusGroup) filters.push("status IN ('approved', 'active', 'pending', 'pending_activation')");
  }
  if (role) {
    values.push(role);
    filters.push(`role = $${values.length}`);
  }
  if (statusGroup) {
    values.push(USER_STATUS_GROUPS[statusGroup]);
    filters.push(`status = ANY($${values.length}::text[])`);
  } else if (status) {
    values.push(status);
    filters.push(`status = $${values.length}`);
  }
  if (search) {
    values.push(`%${search.replace(/[!%_]/g, '!$&')}%`);
    const term = `$${values.length}`;
    filters.push(`(email ILIKE ${term} ESCAPE '!'
      OR trim(concat_ws(' ', nullif(first_name, ''), nullif(last_name, ''))) ILIKE ${term} ESCAPE '!'
      OR identifier ILIKE ${term} ESCAPE '!')`);
  }

  const directory = `FROM (${userSelect(staffUpload)}) AS directory WHERE ${filters.join(' AND ')}`;
  const order = archived ? 'admin_archived_at DESC, id DESC' : 'created_at DESC, id DESC';
  if (exportAll) return { users: (await pool.query(`SELECT * ${directory} ORDER BY ${order}`, values)).rows };
  const offset = (page - 1) * limit;

  const [dataResult, countResult] = await Promise.all([
    pool.query(`SELECT * ${directory} ORDER BY ${order}
      LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, limit, offset]),
    pool.query(`SELECT count(*)::int AS total ${directory}`, values),
  ]);

  return { users: dataResult.rows, pagination: { page, limit, total: countResult.rows[0].total } };
}

async function getUserById(id) {
  const result = await pool.query(`${userSelect()} WHERE u.id = $1`, [id]);
  if (result.rows.length === 0) return null;
  const user = result.rows[0];

  const roleTable = {
    student: 'students',
    teacher: 'teachers',
    admin: 'admins',
    supervisor: 'supervisors',
    coordinator: 'coordinators',
  }[user.role];
  if (roleTable) {
    const cols = await pool.query(
      `SELECT * FROM information_schema.columns WHERE table_name = $1`,
      [roleTable]
    );
    const columnList = cols.rows.map((c) => c.column_name).filter((c) => c !== 'user_id');
    const roleResult = await pool.query(
      `SELECT ${columnList.join(', ')} FROM ${roleTable} WHERE user_id = $1`,
      [id]
    );
    if (roleResult.rows[0]) {
      return { ...user, profile: roleResult.rows[0] };
    }
  }
  return { ...user, profile: {} };
}

async function updateUser(id, payload) {
  const fields = [];
  const values = [];
  let i = 1;
  const allowed = ['email', 'phone', 'status'];
  for (const key of allowed) {
    if (payload[key] !== undefined) {
      fields.push(`${key} = $${i}`);
      values.push(payload[key]);
      i += 1;
    }
  }
  if (fields.length === 0) return getUserById(id);
  values.push(id);
  const { rowCount } = await pool.query(
    `UPDATE users SET ${fields.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = $${i} AND admin_archived_at IS NULL`,
    values
  );
  return rowCount ? getUserById(id) : null;
}

async function changeDirectoryUserStatus(id, status) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [account] } = await client.query(
      `SELECT id, email, role, status, updated_at, temporary_password_expires_at, admin_archived_at
       FROM users WHERE id = $1 FOR UPDATE`,
      [id],
    );
    let result = null;
    let ended = [];
    if (account?.admin_archived_at) {
      await client.query('COMMIT');
      return { archived: true };
    }
    if (account) {
      const { temporary_password_expires_at: temporaryExpiry, ...user } = account;
      const usesTemporaryCredentials = supportsTemporaryActivation(user.role)
        && (temporaryExpiry != null || user.status === 'pending_activation');
      const next = status === 'approved' && usesTemporaryCredentials ? 'pending_activation' : status;
      const alreadyActive = next === 'approved' && USER_STATUS_GROUPS.active.includes(user.status);
      const changed = user.status !== next && !alreadyActive;
      if (changed) {
        const deactivating = next === 'disapproved';
        const { rows: [updated] } = await client.query(
          `UPDATE users SET status = $2, updated_at = CURRENT_TIMESTAMP,
             temporary_password_expires_at = CASE WHEN $3 THEN CURRENT_TIMESTAMP ELSE temporary_password_expires_at END,
             login_security_version = login_security_version + CASE WHEN $4 THEN 1 ELSE 0 END
           WHERE id = $1 RETURNING status, updated_at`,
          [id, next, deactivating && usesTemporaryCredentials, deactivating],
        );
        Object.assign(user, updated);
        if (deactivating) {
          await revokeApprovalTokens(id, client);
          ended = await endSessions(client, id);
        }
      }
      result = { user, changed };
    }
    await client.query('COMMIT');
    if (ended.length) disconnectSessions(ended);
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function changeDirectoryUserArchive(id, archived) {
  const result = await withAccount(id, async (db) => {
    const { rowCount } = await db.query(
      `UPDATE users SET admin_archived_at = CASE WHEN $2 THEN CURRENT_TIMESTAMP ELSE NULL END,
         status = 'disapproved', updated_at = CURRENT_TIMESTAMP,
         temporary_password_expires_at = CASE WHEN $2 AND temporary_password_expires_at IS NOT NULL
           THEN CURRENT_TIMESTAMP ELSE temporary_password_expires_at END,
         login_security_version = login_security_version + CASE WHEN $2 THEN 1 ELSE 0 END
       WHERE id = $1 AND (admin_archived_at IS NOT NULL) <> $2`, [id, archived],
    );
    if (!rowCount || !archived) return { changed: Boolean(rowCount), ended: [] };
    await revokeApprovalTokens(id, db);
    return { changed: true, ended: await endSessions(db, id) };
  });
  if (result?.ended.length) disconnectSessions(result.ended);
  return result?.changed ?? null;
}

async function resetUserPassword(id, providedPassword) {
  const tempPassword = providedPassword || generateTemporaryPassword();
  const hashed = await hashPassword(tempPassword);
  const { rowCount } = await pool.query(
    `UPDATE users SET password = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND admin_archived_at IS NULL`,
    [hashed, id]
  );
  return rowCount ? { tempPassword } : null;
}

const ROLE_LABELS = {
  teacher: 'Teacher',
  supervisor: 'Supervisor',
  coordinator: 'Coordinator',
  student: 'Student',
  admin: 'Admin',
};

async function getPendingCoordinators() {
  const result = await pool.query(
    `SELECT u.id, u.email, u.role, u.status, u.created_at,
            c.first_name, c.last_name, c.employee_id, c.department, c.designation
     FROM users u
     JOIN coordinators c ON u.id = c.user_id
     WHERE u.status = 'pending'
     ORDER BY u.created_at DESC`
  );
  return result.rows;
}

async function updateAdminProfile(userId, { firstName, lastName, email, phone, department, photoUrl }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const fields = [];
    const values = [];
    let i = 1;
    const allowed = ['first_name', 'last_name', 'email', 'phone', 'department', 'photo_url'];
    const updates = {
      first_name: firstName,
      last_name: lastName,
      email,
      phone,
      department,
      photo_url: photoUrl,
    };

    for (const key of allowed) {
      if (updates[key] !== undefined && updates[key] !== null && updates[key] !== '') {
        fields.push(`${key} = $${i}`);
        values.push(updates[key]);
        i += 1;
      }
    }

    if (fields.length > 0) {
      fields.push(`updated_at = CURRENT_TIMESTAMP`);
      await client.query(
        `UPDATE admins SET ${fields.join(', ')} WHERE user_id = $${i}`,
        [...values, userId]
      );
    }

    await client.query('COMMIT');

    const result = await pool.query(
      `SELECT u.id, u.email, u.role, u.status, u.phone, u.created_at, a.first_name, a.last_name, a.employee_id, a.department, a.photo_url
       FROM users u JOIN admins a ON u.id = a.user_id
       WHERE u.id = $1`,
      [userId]
    );
    return result.rows[0] || null;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function updateAdminPassword(userId, currentPassword, newPassword) {
  const userResult = await pool.query(
    `SELECT u.password FROM users u WHERE u.id = $1 AND u.role = 'admin'`,
    [userId]
  );

  if (userResult.rows.length === 0) return null;

  const { comparePassword } = require('../utils/hashPassword');
  const match = await comparePassword(currentPassword, userResult.rows[0].password);
  if (!match) {
    throw new Error('Current password is incorrect');
  }

  const { hashPassword } = require('../utils/hashPassword');
  const newHash = await hashPassword(newPassword);
  await pool.query(
    `UPDATE users SET password = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
    [newHash, userId]
  );
  return true;
}

async function getPendingStaff() {
  const result = await pool.query(
    `SELECT u.id, u.email, u.role, u.status, u.created_at,
           COALESCE(s.first_name, t.first_name, sup.first_name, c.first_name, '') AS first_name,
           COALESCE(s.last_name, t.last_name, sup.last_name, c.last_name, '')      AS last_name,
           COALESCE(s.student_number, t.employee_id, sup.employee_id, c.employee_id, '') AS identifier,
           COALESCE(c.department, t.department, sup.department, '') AS department
    FROM users u
    LEFT JOIN students s        ON u.id = s.user_id       AND u.role = 'student'
    LEFT JOIN teachers t        ON u.id = t.user_id       AND u.role = 'teacher'
    LEFT JOIN supervisors sup   ON u.id = sup.user_id     AND u.role = 'supervisor'
    LEFT JOIN coordinators c    ON u.id = c.user_id       AND u.role = 'coordinator'
    WHERE u.status = 'pending' AND u.role IN ('teacher', 'supervisor', 'coordinator')
    ORDER BY u.created_at DESC`
  );
  return result.rows;
}

// Approval flips the account to 'approved' and returns it; the controller then
// calls approvalLink.issueAndEmailApprovalLink(), which decides whether the
// recipient needs a set-password link or only an approval notice. Keeping the
// decision there means every approve route behaves identically.
async function approveCoordinator(id) {
  const result = await pool.query(
    `UPDATE users
     SET status = 'approved', updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND status = 'pending' AND role = 'coordinator'
     RETURNING id, email, role, password`,
    [id]
  );
  if (result.rows.length === 0) return null;

  const user = result.rows[0];

  const coordResult = await pool.query(
    `SELECT first_name, last_name FROM coordinators WHERE user_id = $1`,
    [id]
  );
  const profile = coordResult.rows[0] || {};
  return { user, profile };
}

async function rejectCoordinator(id) {
  const result = await pool.query(
    `UPDATE users
     SET status = 'disapproved', updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND status = 'pending' AND role = 'coordinator'
     RETURNING id, email, role`,
    [id]
  );
  if (result.rows.length === 0) return null;

  const user = result.rows[0];
  const coordResult = await pool.query(
    `SELECT first_name, last_name FROM coordinators WHERE user_id = $1`,
    [id]
  );
  const profile = coordResult.rows[0] || {};
  return { user, profile };
}

async function getSettings() {
  const result = await pool.query(
    `SELECT id, system_name, logo_url, school_name, school_address,
            academic_year, semester, attendance_time_in, attendance_time_out, announcements,
            immersion_start_date, immersion_end_date, auto_activate, auto_deactivate,
            access_student, access_teacher, access_coordinator, access_supervisor,
            required_hours, working_days,
            maintenance_mode, maintenance_message,
            maintenance_started_at AT TIME ZONE 'UTC' AS maintenance_started_at,
            maintenance_estimated_end AT TIME ZONE 'UTC' AS maintenance_estimated_end,
            updated_by, updated_at
     FROM system_settings WHERE id = 1`
  );
  return result.rows[0] || null;
}

function getMaintenanceStatus() {
  return readMaintenance(pool);
}

async function updateSettings(payload, updatedBy) {
  const fields = [];
  const values = [];
  let i = 1;
  const allowed = [
    'system_name', 'logo_url', 'school_name', 'school_address',
    'academic_year', 'semester', 'attendance_time_in', 'attendance_time_out', 'announcements',
    'immersion_start_date', 'immersion_end_date', 'auto_activate', 'auto_deactivate',
    'access_student', 'access_teacher', 'access_coordinator', 'access_supervisor',
    'required_hours', 'working_days',
    'maintenance_mode', 'maintenance_message', 'maintenance_estimated_end', 'maintenance_started_at',
  ];
  for (const key of allowed) {
    if (payload[key] !== undefined) {
      fields.push(`${key} = $${i}`);
      values.push(payload[key]);
      i += 1;
    }
  }
  values.push(updatedBy, 1);
  await pool.query(
    `UPDATE system_settings
     SET ${fields.join(', ')}, updated_by = $${i}, updated_at = CURRENT_TIMESTAMP
     WHERE id = $${i + 1}`,
    values
  );
  return getSettings();
}

const ACCESS_LOG_JOINS = `
  FROM audit_logs al
  LEFT JOIN users u ON al.user_id = u.id
  LEFT JOIN students s ON u.id = s.user_id AND u.role = 'student'
  LEFT JOIN teachers t ON u.id = t.user_id AND u.role = 'teacher'
  LEFT JOIN admins a ON u.id = a.user_id AND u.role = 'admin'
  LEFT JOIN supervisors sup ON u.id = sup.user_id AND u.role = 'supervisor'
  LEFT JOIN coordinators c ON u.id = c.user_id AND u.role = 'coordinator'`;
const ACCESS_LOG_FIRST_NAME = "COALESCE(s.first_name, t.first_name, a.first_name, sup.first_name, c.first_name, '')";
const ACCESS_LOG_LAST_NAME = "COALESCE(s.last_name, t.last_name, a.last_name, sup.last_name, c.last_name, '')";

function accessLogDates({ dateFrom, dateTo }, column) {
  const filters = [];
  const values = [];
  // audit_logs stores timestamps in the database session's time zone.
  // Convert Manila midnights to that same zone before comparing.
  if (dateFrom) {
    values.push(dateFrom);
    filters.push(`${column} >= ($1::date::timestamp AT TIME ZONE '${TZ}') AT TIME ZONE current_setting('TimeZone')`);
  }
  if (dateTo) {
    values.push(dateTo);
    filters.push(`${column} < (($${values.length}::date + 1)::timestamp AT TIME ZONE '${TZ}') AT TIME ZONE current_setting('TimeZone')`);
  }
  return { filters, values };
}

async function getLogs({
  page = 1, limit = 10, action, role, status, module, search, dateFrom, dateTo, includeActions,
}) {
  const { filters, values } = accessLogDates({ dateFrom, dateTo }, 'al.created_at');
  const addValue = (value) => '$' + values.push(value);
  const contains = (value) => '%' + value.replace(/[!%_]/g, '!$&') + '%';

  if (action) filters.push(`LOWER(al.action) = ${addValue(action.toLowerCase())}`);
  if (role) filters.push(`u.role = ${addValue(role)}`);
  if (status) filters.push(`COALESCE(NULLIF(LOWER(al.status), ''), 'success') = ${addValue(status)}`);
  if (module) filters.push(`al.module ILIKE ${addValue(contains(module))} ESCAPE '!'`);
  if (search) {
    const term = addValue(contains(search));
    const fields = [
      `trim(concat_ws(' ', NULLIF(${ACCESS_LOG_FIRST_NAME}, ''), NULLIF(${ACCESS_LOG_LAST_NAME}, '')))`,
      'u.email', 'al.action', 'al.details', 'al.module', 'al.device', 'al.ip_address',
    ];
    filters.push('(' + fields.map((field) => `${field} ILIKE ${term} ESCAPE '!'`).join(' OR ') + ')');
  }

  const whereClause = filters.length ? 'WHERE ' + filters.join(' AND ') : '';
  const offset = (page - 1) * limit;
  const [dataResult, countResult, actions] = await Promise.all([
    pool.query(`
      SELECT al.id, al.user_id, al.action, al.details, al.module, al.status, al.device, al.ip_address,
             al.created_at AT TIME ZONE current_setting('TimeZone') AS created_at,
             ${ACCESS_LOG_FIRST_NAME} AS first_name,
             ${ACCESS_LOG_LAST_NAME} AS last_name,
             u.email, u.role
      ${ACCESS_LOG_JOINS} ${whereClause}
      ORDER BY al.created_at DESC NULLS LAST, al.id DESC
      LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, limit, offset]),
    pool.query(`SELECT count(*)::int AS total ${ACCESS_LOG_JOINS} ${whereClause}`, values),
    includeActions ? getAccessLogActions(dateFrom, dateTo) : undefined,
  ]);

  return {
    logs: dataResult.rows,
    pagination: { page, limit, total: countResult.rows[0].total },
    ...(actions ? { actions } : {}),
  };
}

async function getAccessLogActions(dateFrom, dateTo) {
  const { filters, values } = accessLogDates({ dateFrom, dateTo }, 'created_at');
  const where = filters.length ? 'WHERE ' + filters.join(' AND ') : '';
  const { rows } = await pool.query(`
    SELECT DISTINCT lower(action) AS action FROM audit_logs ${where} ORDER BY action`, values);
  return rows.map(({ action }) => action);
}

const ACCESS_LOG_EXPORT_LIMIT = 10000;

async function getLogsForExport(filters) {
  const { logs, pagination } = await getLogs({
    ...filters, page: 1, limit: ACCESS_LOG_EXPORT_LIMIT, includeActions: false,
  });
  return {
    rows: logs.map((row) => ({ ...row, created_at: row.created_at?.toISOString() })),
    truncated: pagination.total > logs.length,
  };
}

async function deleteLog(id) {
  const result = await pool.query('DELETE FROM audit_logs WHERE id = $1 RETURNING id', [id]);
  return { deleted: result.rowCount || 0 };
}

async function deleteLogs({ ids = [], dateFrom, dateTo } = {}) {
  if (ids.length > 0) {
    const result = await pool.query('DELETE FROM audit_logs WHERE id = ANY($1::int[])', [ids]);
    return { deleted: result.rowCount || 0 };
  }

  const { filters, values } = accessLogDates({ dateFrom, dateTo }, 'created_at');
  if (!filters.length) return { deleted: 0 };
  const result = await pool.query('DELETE FROM audit_logs WHERE ' + filters.join(' AND '), values);
  return { deleted: result.rowCount || 0 };
}

async function clearAccessLogs() {
  const result = await pool.query('DELETE FROM audit_logs');
  return { deleted: result.rowCount || 0 };
}

async function getNotifications(userId) {
  const result = await pool.query(
    `SELECT id, title, message, type, is_read, action_url, related_user_id, created_at
     FROM notifications
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT 100`,
    [userId]
  );
  return result.rows;
}

async function createNotification({
  userId, title, message, type = 'info', actionUrl = '', relatedUserId = null,
}) {
  const result = await pool.query(
    `INSERT INTO notifications (user_id, title, message, type, action_url, related_user_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, title, message, type, is_read, action_url, related_user_id, created_at`,
    [userId, title, message, type, actionUrl, relatedUserId]
  );
  return result.rows[0];
}

async function markNotificationsRead(userId) {
  await pool.query(
    `UPDATE notifications SET is_read = true WHERE user_id = $1 AND is_read = false`,
    [userId]
  );
  return { success: true };
}

async function deleteNotification(userId, notificationId) {
  const result = await pool.query(
    'DELETE FROM notifications WHERE id = $1 AND user_id = $2 RETURNING id',
    [notificationId, userId]
  );
  return { deleted: result.rowCount || 0 };
}

async function deleteAllNotifications(userId) {
  const result = await pool.query('DELETE FROM notifications WHERE user_id = $1', [userId]);
  return { deleted: result.rowCount || 0 };
}

async function ensureCoordinatorRegistrationNotifications(adminId) {
  const pending = await getPendingCoordinators();
  const existing = await pool.query(
    `SELECT related_user_id FROM notifications
     WHERE user_id = $1 AND type = 'coordinator_registration' AND is_read = false`,
    [adminId]
  );
  const alreadyNotified = new Set(
    existing.rows.map((r) => r.related_user_id).filter((v) => v !== null)
  );

  for (const coord of pending) {
    if (!alreadyNotified.has(coord.id)) {
      const fullName = `${coord.first_name || ''} ${coord.last_name || ''}`.trim() || coord.email;
      await createNotification({
        userId: adminId,
        title: 'New Coordinator Registration',
        message: `A new Coordinator ${fullName} is awaiting your approval.`,
        type: 'coordinator_registration',
        actionUrl: '/dashboard/admin/coordinators',
        relatedUserId: coord.id,
      });
    }
  }

  const announcements = await pool.query(
    `SELECT announcements FROM system_settings WHERE id = 1 AND announcements IS NOT NULL`
  );
  if (announcements.rows[0]?.announcements) {
    const existingAnn = await pool.query(
      `SELECT id FROM notifications WHERE user_id = $1 AND type = 'announcement' AND is_read = false LIMIT 1`,
      [adminId]
    );
    if (existingAnn.rows.length === 0) {
      await createNotification({
        userId: adminId,
        title: 'System Announcement',
        message: announcements.rows[0].announcements,
        type: 'announcement',
        actionUrl: '/dashboard/admin/settings',
      });
    }
  }
}

async function getUnreadNotificationCount(userId) {
  const result = await pool.query(
    `SELECT COUNT(*)::int AS total FROM notifications WHERE user_id = $1 AND is_read = false`,
    [userId]
  );
  return Number(result.rows[0]?.total) || 0;
}

async function getReport(type) {
  let query = '';
  switch (type) {
    case 'attendance':
      query = `
        SELECT sa.id, s.first_name, s.last_name, tb.batch_label,
               sa.date, sa.status, sa.check_in_time, sa.check_out_time
        FROM student_attendance sa
        JOIN students s ON sa.student_id = s.id
        JOIN teacher_batches tb ON sa.teacher_batch_id = tb.id
        ORDER BY sa.date DESC, sa.id DESC`;
      break;
    case 'students':
      query = `
        SELECT u.id, u.email, u.status, u.created_at,
               s.first_name, s.last_name, s.student_number, s.grade_level, s.section, s.track_strand,
               s.school, s.preferred_company
        FROM users u
        JOIN students s ON u.id = s.user_id
        ORDER BY u.created_at DESC`;
      break;
    case 'requirements':
      query = `
        SELECT srs.id, srs.status AS submission_status, srs.progress,
               srs.submitted_at, s.first_name, s.last_name, s.student_number,
               (SELECT COUNT(*) FROM student_documents sd WHERE sd.submission_id = srs.id) AS documents_count
        FROM student_requirement_submissions srs
        JOIN students s ON srs.student_id = s.id
        ORDER BY srs.created_at DESC`;
      break;
    case 'evaluations':
      query = `
        SELECT e.id, e.evaluation_type, e.rating, e.comments, e.created_at,
               s.first_name, s.last_name, s.student_number,
               u_eval.email AS evaluator_email, u_eval.role AS evaluator_role
        FROM evaluations e
        JOIN students s ON e.student_id = s.id
        LEFT JOIN users u_eval ON e.evaluator_id = u_eval.id
        ORDER BY e.created_at DESC`;
      break;
    case 'coordinators':
      query = `
        SELECT u.id, u.email, u.status, u.created_at,
               c.first_name, c.last_name, c.employee_id, c.department, c.designation
        FROM users u
        JOIN coordinators c ON u.id = c.user_id
        ORDER BY u.created_at DESC`;
      break;
    case 'users':
      query = `SELECT u.id, u.email, u.role, u.status, u.created_at,
                      COALESCE(s.first_name, t.first_name, a.first_name, sup.first_name, c.first_name, '') AS first_name,
                      COALESCE(s.last_name, t.last_name, a.last_name, sup.last_name, c.last_name, '') AS last_name
               FROM users u
               LEFT JOIN students s ON u.id = s.user_id AND u.role = 'student'
               LEFT JOIN teachers t ON u.id = t.user_id AND u.role = 'teacher'
               LEFT JOIN admins a ON u.id = a.user_id AND u.role = 'admin'
               LEFT JOIN supervisors sup ON u.id = sup.user_id AND u.role = 'supervisor'
               LEFT JOIN coordinators c ON u.id = c.user_id AND u.role = 'coordinator'
               ORDER BY u.created_at DESC`;
      break;
    default:
      throw new Error('Unknown report type');
  }
  const result = await pool.query(query);
  return result.rows;
}

module.exports = {
  ensureAdminTables,
  getUsers,
  getUserDirectorySummary,
  USER_STATUS_GROUPS,
  getUserById,
  updateUser,
  changeDirectoryUserStatus,
  changeDirectoryUserArchive,
  resetUserPassword,
  updateAdminProfile,
  updateAdminPassword,
  getPendingCoordinators,
  getPendingStaff,
  approveCoordinator,
  rejectCoordinator,
  getSettings,
  updateSettings,
  getMaintenanceStatus,
  getLogs,
  getLogsForExport,
  deleteLog,
  deleteLogs,
  clearAccessLogs,
  getNotifications,
  createNotification,
  markNotificationsRead,
  deleteNotification,
  deleteAllNotifications,
  ensureCoordinatorRegistrationNotifications,
  getUnreadNotificationCount,
  getReport,
  ROLE_LABELS,
};

async function getImmersionAccess() {
  const settings = await getSettings();
  if (!settings) return null;

  return {
    phase: computePeriodStatus(settings.immersion_start_date, settings.immersion_end_date),
    startDate: settings.immersion_start_date,
    endDate: settings.immersion_end_date,
    autoActivate: settings.auto_activate,
    autoDeactivate: settings.auto_deactivate,
    access: {
      student: settings.access_student,
      teacher: settings.access_teacher,
      coordinator: settings.access_coordinator,
      supervisor: settings.access_supervisor,
    },
  };
}

module.exports = {
  ensureAdminTables,
  getUsers,
  getUserDirectorySummary,
  USER_STATUS_GROUPS,
  getUserById,
  updateUser,
  changeDirectoryUserStatus,
  changeDirectoryUserArchive,
  resetUserPassword,
  updateAdminProfile,
  updateAdminPassword,
  getPendingCoordinators,
  getPendingStaff,
  approveCoordinator,
  rejectCoordinator,
  getSettings,
  updateSettings,
  getMaintenanceStatus,
  getLogs,
  getLogsForExport,
  deleteLog,
  deleteLogs,
  clearAccessLogs,
  getNotifications,
  createNotification,
  markNotificationsRead,
  deleteNotification,
  deleteAllNotifications,
  ensureCoordinatorRegistrationNotifications,
  getUnreadNotificationCount,
  getReport,
  ROLE_LABELS,
  getImmersionPeriods,
  createImmersionPeriod,
  updateImmersionPeriod,
  deleteImmersionPeriod,
  computePeriodStatus,
  getImmersionAccess,
};
