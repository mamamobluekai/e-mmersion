const { normalizeEmail } = require('../utils/normalizeEmail');
const staffActivation = require('./studentActivation.service');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FIELDS = [
  ['employeeId', 'Employee ID', 100],
  ['firstName', 'First Name', 100],
  ['lastName', 'Last Name', 100],
  ['email', 'Email', 255],
  ['phone', 'Phone Number', 50],
  ['department', 'Department', 255],
  ['position', 'Position', 255],
];
const REQUIRED_FIELDS = new Set(['firstName', 'lastName', 'email']);
const PROFILE_TABLE = { teacher: 'teachers', coordinator: 'coordinators' };

function validateStaffAccount(input, role, { bulk = false } = {}) {
  const account = {};
  for (const [key, label, maxLength] of FIELDS) {
    const value = input[key];
    const field = key === 'employeeId' && role === 'coordinator' ? 'Coordinator ID' : label;
    if (value != null && typeof value !== 'string') {
      return { error: `${field} must be text.` };
    }
    const trimmed = value?.trim() ?? '';
    account[key] = key === 'email' ? normalizeEmail(trimmed) : trimmed;
    if (!account[key] && (REQUIRED_FIELDS.has(key) || (bulk && key !== 'phone'))) {
      return { error: `${field} is required.` };
    }
    if (Array.from(account[key]).length > maxLength) {
      return { error: `${field} must be ${maxLength} characters or fewer.` };
    }
    if (account[key].includes('\0')) {
      return { error: `${field} contains an invalid character.` };
    }
  }
  if (!EMAIL_PATTERN.test(account.email)) {
    return { error: `Invalid email: ${account.email}` };
  }
  return { account };
}

async function findStaffEmailConflicts(client, emails) {
  if (!emails.length) return new Set();
  // Older manual accounts can still have uppercase addresses or Gmail aliases.
  const { rows } = await client.query(`
    SELECT canonical_email
    FROM (
      SELECT CASE
        WHEN lower(split_part(email, '@', 2)) IN ('gmail.com', 'googlemail.com')
          THEN lower(replace(split_part(split_part(email, '@', 1), '+', 1), '.', '') || '@' || split_part(email, '@', 2))
        ELSE lower(email)
      END AS canonical_email FROM users
    ) AS existing
    WHERE canonical_email = ANY($1::text[])`, [emails]);
  return new Set(rows.map(({ canonical_email }) => canonical_email));
}

async function insertPendingStaff(client, role, account) {
  const { email, phone, firstName, lastName, employeeId, department, position } = account;
  const { passwordHash, temporaryPassword } = await staffActivation.createTemporaryCredential();
  const { rows: [user] } = await client.query(`
    INSERT INTO users (email, password, role, phone, status, temporary_password_expires_at)
    VALUES ($1, $2, $3, $4, 'pending_activation', CURRENT_TIMESTAMP + make_interval(hours => $5))
    ON CONFLICT (email) DO NOTHING
    RETURNING id, email, role, status, phone, created_at`, [email, passwordHash, role, phone || null, staffActivation.TEMPORARY_PASSWORD_TTL_HOURS]);
  if (!user) return { error: `Duplicate email: ${email}` };

  const profile = await client.query(`
    INSERT INTO ${PROFILE_TABLE[role]} (user_id, first_name, last_name, employee_id, department, designation)
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (employee_id) DO NOTHING
    RETURNING id`, [user.id, firstName, lastName, employeeId || null, department || null, position || null]);
  if (!profile.rowCount) {
    const label = role === 'coordinator' ? 'coordinator ID' : 'employee ID';
    return { error: `Duplicate ${label}: ${employeeId}` };
  }
  return { user: { ...user, first_name: firstName, last_name: lastName }, temporaryPassword };
}

module.exports = { validateStaffAccount, findStaffEmailConflicts, insertPendingStaff };
