const pool = require('../../db');
const { isValidManilaDate, nowInManilaDateOnly } = require('../../utils/manilaDate');
const path = require('path');
const cloudinary = require('../../db/cloudinary');
const streamifier = require('streamifier');
const PDFDocument = require('pdfkit');
const XLSX = require('xlsx');
const { hashPassword } = require('../../utils/hashPassword');
const { validatePassword, validateConfirmation } = require('../../utils/passwordPolicy');
const { generateTemporaryPassword } = require('../../utils/generatePassword');
const { login } = require('../user.controller');
const adminService = require('../../services/admin.service');
const periodArchiveService = require('../../services/periodArchive.service');
const approvalLink = require('../../services/approvalLink.service');
const studentActivation = require('../../services/studentActivation.service');
const { sendSpreadsheetExport } = require('../../services/spreadsheetExport.service');
const { positiveId } = require('../../services/partnerDeploymentPolicy');
const { validateStaffAccount, findStaffEmailConflicts, insertPendingStaff } = require('../../services/staffAccount.service');
const { accountEmailParameters, ACCOUNT_EMAIL_ID } = require('../../utils/normalizeEmail');

// Token issuing, revocation and the approval email all live in one service so
// every route below behaves the same way. See services/approvalLink.service.js.
const { ROLE_LABELS } = approvalLink;

// Every approval route below uses approvalLink.issueAndEmailApprovalLink() to
// mail a fresh one-time "set your password" link, and
// approvalLink.revokeApprovalTokens() to invalidate outstanding links when an
// account is deactivated.

const directoryDate = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: 'Asia/Manila' });
const directoryReport = {
  filename: 'user-directory',
  sheetName: 'Users',
  columns: [
    ['Name', 30, (user) => `${user.first_name} ${user.last_name}`.trim()],
    ['Email', 35, (user) => user.email],
    ['Role', 18, (user) => ROLE_LABELS[user.role] || user.role],
    ['ID', 20, (user) => user.identifier],
    ['Status', 24, (user) => user.admin_archived_at ? 'Archived' : ({ approved: 'Active', active: 'Active', pending: 'Waiting for approval', pending_activation: 'Needs to set password', disapproved: 'Inactive' }[user.status] || user.status)],
    ['Joined', 16, (user) => user.created_at && directoryDate.format(user.created_at)],
    ['Date removed', 16, (user) => user.admin_archived_at && directoryDate.format(user.admin_archived_at)],
  ],
};

const listUsers = ({ staffUpload = false, exportAll = false } = {}) => async (req, res) => {
  const { search = '', role = '', status = '', statusGroup = '', archive = '', format = 'xlsx' } = req.query;
  const page = Number(req.query.page ?? 1);
  const limit = Number(req.query.limit ?? 20);
  if (![search, role, status, statusGroup].every((value) => typeof value === 'string') ||
      (statusGroup && !Object.hasOwn(adminService.USER_STATUS_GROUPS, statusGroup)) ||
      (archive !== '' && (archive !== 'true' || staffUpload || status || statusGroup)) ||
      (staffUpload && ((role && !['teacher', 'coordinator'].includes(role)) || status ||
        (statusGroup && !['active', 'pending'].includes(statusGroup)))) ||
      !Number.isInteger(page) || page < 1 || page > 2147483647 ||
      !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return res.status(400).json({ error: 'Invalid user directory filters or page size.' });
  }
  if (exportAll && !['xlsx', 'csv'].includes(format)) {
    return res.status(400).json({ error: 'Choose Excel or CSV as the export format.' });
  }

  try {
    const result = await adminService.getUsers({ search: search.trim(), role, status, statusGroup,
      staffUpload, archived: archive === 'true', page, limit, exportAll });
    if (exportAll) return sendSpreadsheetExport(res, directoryReport, result.users, format);
    res.json(result);
  } catch (err) {
    console.error('Get users error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const getAllUsers = listUsers();
const getStaffUploadAccounts = listUsers({ staffUpload: true });
const exportUsers = listUsers({ exportAll: true });

const getUserDirectorySummary = async (req, res) => {
  try {
    res.json({ summary: await adminService.getUserDirectorySummary() });
  } catch (err) {
    console.error('Get user directory summary error:', err);
    res.status(500).json({ error: 'Could not load account totals.' });
  }
};

const getCoordinators = async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.email, u.role, u.status, c.first_name, c.last_name, c.department, u.created_at
       FROM users u
       JOIN coordinators c ON u.id = c.user_id
       WHERE u.status = 'approved'
       ORDER BY c.first_name, c.last_name`
    );
    res.json({ coordinators: result.rows });
  } catch (err) {
    console.error('Get coordinators error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const getUsersByStatus = async (req, res) => {
  try {
    const { status } = req.params;
    const result = await pool.query(
      `SELECT u.id, u.email, u.role, u.status, u.created_at,
              COALESCE(s.first_name, t.first_name, a.first_name, sup.first_name, c.first_name, '') as first_name,
              COALESCE(s.last_name, t.last_name, a.last_name, sup.last_name, c.last_name, '') as last_name,
              COALESCE(s.student_number, t.employee_id, a.employee_id, sup.employee_id, c.employee_id, '') as identifier
       FROM users u
       LEFT JOIN students s ON u.id = s.user_id AND u.role = 'student'
       LEFT JOIN teachers t ON u.id = t.user_id AND u.role = 'teacher'
       LEFT JOIN admins a ON u.id = a.user_id AND u.role = 'admin'
       LEFT JOIN supervisors sup ON u.id = sup.user_id AND u.role = 'supervisor'
       LEFT JOIN coordinators c ON u.id = c.user_id AND u.role = 'coordinator'
       WHERE u.status = $1 AND u.admin_archived_at IS NULL
       ORDER BY u.created_at DESC`,
      [status]
    );
    res.json({ users: result.rows });
  } catch (err) {
    console.error('Get users by status error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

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

async function writeAuditLog(req, action, details = '', module = '', status = 'success', device = '') {
  try {
    await ensureAdminTables();
    const userId = req && req.user ? req.user.id : null;
    const ipAddress = req && req.ip ? req.ip : null;
    const userAgent = req && req.headers ? req.headers['user-agent'] || '' : '';
    const finalDevice = device || userAgent;
    await pool.query(
      `INSERT INTO audit_logs (user_id, action, details, module, status, device, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [userId, action, details, module, status, finalDevice, ipAddress]
    );
  } catch (err) {
    console.error('Audit log error:', err.message);
  }
}

function uploadBufferToCloudinary(buffer, resourceType, originalName) {
  return new Promise((resolve, reject) => {
    const options = {
      resource_type: resourceType,
      folder: 'admin_uploads',
      use_filename: true,
      unique_filename: true,
    };

    const stream = cloudinary.uploader.upload_stream(
      options,
      (err, result) => (err ? reject(err) : resolve(result))
    );
    streamifier.createReadStream(buffer).pipe(stream);
  });
}

function sendCsv(res, filename, rows) {
  const headers = rows.length ? Object.keys(rows[0]) : ['message'];
  const bodyRows = rows.length ? rows : [{ message: 'No records found' }];
  const csv = [
    headers.join(','),
    ...bodyRows.map((row) => headers.map((key) => `"${String(row[key] ?? '').replace(/"/g, '""')}"`).join(',')),
  ].join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
  res.send(csv);
}

function sendExcel(res, filename, rows) {
  const worksheet = XLSX.utils.json_to_sheet(rows.length ? rows : [{ message: 'No records found' }]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Report');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.xlsx"`);
  res.send(buffer);
}

function sendPdf(res, filename, rows, title) {
  const doc = new PDFDocument({ margin: 36, size: 'A4' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.pdf"`);
  doc.pipe(res);
  doc.fontSize(16).text(title, { underline: true });
  doc.moveDown();
  (rows.length ? rows : [{ message: 'No records found' }]).forEach((row) => {
    doc.fontSize(9).text(Object.entries(row).map(([key, value]) => `${key}: ${value ?? ''}`).join(' | '));
    doc.moveDown(0.4);
  });
  doc.end();
}

const createAdmin = async (req, res) => {
  const client = await pool.connect();
  try {
    const {
      firstName,
      lastName,
      email,
      password,
      employeeId,
      department,
      phone,
    } = req.body;

    if (!firstName || !lastName || !email || !password) {
      return res.status(400).json({ error: 'First name, last name, email, and password are required.' });
    }

    const problem = validatePassword(password);
    if (problem) return res.status(400).json({ error: problem });

    const trimmedEmail = String(email).trim();
    const trimmedEmployeeId = employeeId ? String(employeeId).trim() : null;

    const existingUser = await client.query('SELECT id FROM users WHERE email = $1', [trimmedEmail]);
    if (existingUser.rows.length > 0) {
      return res.status(409).json({ error: 'Email already registered.' });
    }

    if (trimmedEmployeeId) {
      const existingAdmin = await client.query('SELECT id FROM admins WHERE employee_id = $1', [trimmedEmployeeId]);
      if (existingAdmin.rows.length > 0) {
        return res.status(409).json({ error: 'Employee ID already registered.' });
      }
    }

    await client.query('BEGIN');

    const userResult = await client.query(
      `INSERT INTO users (email, password, role, phone, status)
       VALUES ($1, $2, 'admin', $3, 'approved')
       RETURNING id, email, role, status, phone, created_at`,
      [trimmedEmail, await hashPassword(password), phone ? String(phone).trim() : null]
    );

    const user = userResult.rows[0];
    await client.query(
      `INSERT INTO admins (user_id, first_name, last_name, employee_id, department)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        user.id,
        String(firstName).trim(),
        String(lastName).trim(),
        trimmedEmployeeId,
        department ? String(department).trim() : null,
      ]
    );

    await client.query('COMMIT');

    res.status(201).json({
      message: 'Admin user created.',
      user: {
        ...user,
        first_name: String(firstName).trim(),
        last_name: String(lastName).trim(),
        identifier: trimmedEmployeeId || '',
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Create admin error:', err);
    res.status(500).json({ error: 'Server error.' });
  } finally {
    client.release();
  }
};

const createUser = async (req, res) => {
  const { role, ...input } = req.body || {};
  if (!['teacher', 'coordinator'].includes(role)) {
    return res.status(400).json({ error: 'Role must be teacher or coordinator. Register workplace supervisors through Partner Institutions.' });
  }

  const validation = validateStaffAccount(input, role);
  if (validation.error) return res.status(400).json({ error: validation.error });
  if (!validation.account.phone) return res.status(400).json({ error: 'Phone Number is required.' });
  if (!/^09[0-9]{9}$/.test(validation.account.phone)) {
    return res.status(400).json({ error: 'Enter an 11-digit phone number starting with 09.' });
  }
  try {
    let result;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { account } = validation;
      const knownEmails = await findStaffEmailConflicts(client, [account.email]);
      result = knownEmails.has(account.email)
        ? { error: `Duplicate email: ${account.email}` }
        : await insertPendingStaff(client, role, account);
      if (result.error) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: result.error });
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    const { emailSent, emailError } = await studentActivation.sendTemporaryPasswordEmail(result.user, result.temporaryPassword);
    return res.status(201).json({
      message: emailSent ? 'Account created. A temporary password was emailed to the user.'
        : 'Account created. The sign-in email could not be sent. Try resending it from Add Users.',
      user: result.user, emailSent, emailError,
    });
  } catch (error) {
    console.error('Create user error:', error);
    return res.status(500).json({ error: 'Could not create the account.' });
  }
};

const resendStaffCredentials = async (req, res) => {
  const id = req.body?.id;
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  if (id != null && (!Number.isInteger(id) || id < 1 || id > 2147483647)) {
    return res.status(400).json({ error: 'Invalid account ID.' });
  }
  if (id == null && (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  try {
    const accountId = id ?? (await pool.query(`SELECT id FROM users
      WHERE id = ${ACCOUNT_EMAIL_ID} AND role IN ('teacher', 'coordinator')`, accountEmailParameters(email))).rows[0]?.id;
    const recipient = accountId && await approvalLink.getApprovalRecipient(accountId);
    const temporary = recipient?.status === 'pending_activation';
    if (!recipient || !['teacher', 'coordinator'].includes(recipient.role) || !approvalLink.needsPasswordSetup(recipient) ||
      (!temporary && !adminService.USER_STATUS_GROUPS.active.includes(recipient.status))) {
      return res.status(404).json({ error: 'A sign-in email is only available for teachers and coordinators who still need to set a password.' });
    }
    const delivery = temporary ? await studentActivation.resendTemporaryPassword(recipient, recipient.role)
      : await approvalLink.resendApprovalLink(recipient);
    if (delivery.eligible === false) return res.status(409).json({ error: 'This account can no longer receive a temporary password.' });
    if (delivery.superseded) return res.status(409).json({ error: 'The sign-in details changed during this request. Use the newest sign-in email or try again.' });
    const { emailSent, emailError } = delivery;
    await writeAuditLog(req, 'approval_email_resend', `Resent sign-in email for user ${recipient.id}`, '', emailSent ? 'success' : 'failed');
    return res.json({
      message: emailSent ? temporary
        ? `Sign-in email sent. Use the password in the newest email within ${studentActivation.TEMPORARY_PASSWORD_TTL_HOURS} hours.`
        : 'An email with a link to set the password was sent.'
        : temporary ? 'The email could not be sent. The previous temporary password is unchanged.'
          : 'The email failed to send. Try again after checking the mail settings.',
      emailSent, emailError,
    });
  } catch (error) {
    console.error('Resend staff credentials:', error.code || error.name);
    return res.status(500).json({ error: 'Could not resend the sign-in email.' });
  }
};

// The profile name for an account, read from whichever role table holds it.
// Used for the greeting line in the approval email.
async function loadRoleNames(userId, role, client = pool) {
  const table = {
    student: 'students',
    teacher: 'teachers',
    supervisor: 'supervisors',
    coordinator: 'coordinators',
    admin: 'admins',
  }[role];

  if (!table) return {};

  const result = await client.query(
    `SELECT first_name, last_name FROM ${table} WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0] || {};
}

const approveStaff = async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      `UPDATE users SET status = 'approved', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'pending' AND role IN ('teacher', 'supervisor', 'coordinator')
       RETURNING id, email, role, password`,
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'User not found, already processed, or not a teacher/supervisor/coordinator.',
      });
    }

    const user = result.rows[0];

    // Fetch role-specific data to get first_name and last_name for the greeting.
    const roleData = await loadRoleNames(user.id, user.role);
    const userWithNames = { ...user, ...roleData };

    // Staff created by Excel upload have no password yet, so this mails them a
    // one-time set-password link and they set their own on the linked page.
    const { emailSent } = await approvalLink.issueAndEmailApprovalLink(userWithNames);

    await writeAuditLog(req, 'account_approval', `${ROLE_LABELS[user.role]} ${userWithNames.first_name || ''} ${userWithNames.last_name || ''} (${user.email}) approved`);

    res.json({
      message: emailSent
        ? `${ROLE_LABELS[user.role]} approved. Set-your-password link emailed.`
        : `${ROLE_LABELS[user.role]} approved, but the email failed to send.`,
      emailSent,
      // publicUser strips the password hash that decides link-vs-notice.
      user: approvalLink.publicUser(userWithNames),
    });
  } catch (err) {
    console.error('Approve staff error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const disapproveStaff = async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      `UPDATE users SET status = 'disapproved', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'pending' AND role IN ('teacher', 'supervisor', 'coordinator')
       RETURNING id, email, role`,
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'User not found, already processed, or not a teacher/supervisor/coordinator.',
      });
    }

    const user = result.rows[0];

    // Rejecting invalidates any link already mailed out, otherwise the recipient
    // could still set a password and resetPassword would flip the account back
    // to 'approved'.
    await approvalLink.revokeApprovalTokens(user.id);

    // Fetch role-specific data to get first_name and last_name
    const roleData = await loadRoleNames(user.id, user.role);
    const userWithNames = { ...user, ...roleData };
    await writeAuditLog(req, 'account_rejection', `${ROLE_LABELS[user.role]} ${userWithNames.first_name || ''} ${userWithNames.last_name || ''} (${user.email}) disapproved`);
    res.json({ message: `${ROLE_LABELS[user.role]} disapproved.`, user: userWithNames });
  } catch (err) {
    console.error('Disapprove staff error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const archiveUser = async (req, res) => {
  const id = Number(req.params.id);
  const { archived } = req.body || {};
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }
  if (typeof archived !== 'boolean') {
    return res.status(400).json({ error: 'Choose Remove or Restore.' });
  }
  if (archived && id === Number(req.user.id)) {
    return res.status(400).json({ error: 'You cannot remove your own account.' });
  }
  try {
    const changed = await adminService.changeDirectoryUserArchive(id, archived);
    if (changed === null) return res.status(404).json({ error: 'User not found.' });
    if (changed) {
      await writeAuditLog(req, archived ? 'account_archive' : 'account_restore', `${archived ? 'Archived' : 'Restored'} user ${id}`);
    }
    const message = archived ? 'Account moved to the archive.' : 'Account restored to the directory as inactive.';
    res.json({ message, changed });
  } catch (err) {
    console.error('Account archive error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const getUserById = async (req, res) => {
  try {
    const { id } = req.params;
    const user = await adminService.getUserById(Number(id));
    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }
    res.json({ user });
  } catch (err) {
    console.error('Get user error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const updateUser = async (req, res) => {
  try {
    const { id } = req.params;
    const user = await adminService.updateUser(Number(id), req.body);
    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }
    await writeAuditLog(req, 'user_update', `Updated user ${user.id}`);
    res.json({ user });
  } catch (err) {
    console.error('Update user error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const resetUserPassword = async (req, res) => {
  try {
    const { id } = req.params;
    const { password } = req.body || {};
    if (password) {
      const problem = validatePassword(password);
      if (problem) return res.status(400).json({ error: problem });
    }
    const result = await adminService.resetUserPassword(Number(id), password);
    if (!result) {
      return res.status(404).json({ error: 'User not found.' });
    }
    await writeAuditLog(req, 'password_reset', `Password reset for user ${id}`);
    const isTemps = !password;
    res.json({
      message: isTemps
        ? 'Password reset successfully. A temporary password has been generated.'
        : 'Password reset successfully.',
      tempPassword: isTemps ? result.tempPassword : undefined,
    });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

// The admin's generic status toggle, reached from the "Activate account" button
// in User Management and from the user profile modal.
//
// Approving here has to do what the dedicated approve routes do: the account
// has just become usable, and if it still has no password of its own the only
// way its owner learns that is the mail. Previously this route flipped the
// status and said nothing, so newly approved accounts could not sign in at all.
// Deactivating revokes any outstanding link for the same reason as
// disapproveStaff - resetPassword would otherwise re-approve the account.
const updateUserStatus = async (req, res) => {
  const id = Number(req.params.id);
  const { status } = req.body || {};
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }
  if (!['approved', 'disapproved'].includes(status)) {
    return res.status(400).json({ error: 'Choose Activate or Deactivate.' });
  }
  if (status === 'disapproved' && id === Number(req.user.id)) {
    return res.status(400).json({ error: 'You cannot deactivate your own account.' });
  }

  try {
    const transition = await adminService.changeDirectoryUserStatus(id, status);
    if (!transition) return res.status(404).json({ error: 'User not found.' });
    if (transition.archived) return res.status(409).json({ error: 'Restore this account from the archive before changing its access.' });
    const { user, changed } = transition;

    if (!changed) {
      const message = user.status === 'pending_activation' ? 'Account is already awaiting activation.'
        : status === 'approved' ? 'Account is already active.' : 'Account is already inactive.';
      return res.json({ message, user, changed });
    }
    const action = status === 'approved' ? 'account_activation' : 'account_rejection';
    await writeAuditLog(req, action, `Set user ${id} status to ${user.status}`);

    if (status === 'approved' && ['teacher', 'coordinator'].includes(user.role)) {
      if (user.status === 'pending_activation') {
        return res.json({ message: 'The user still needs to set a password. Resend their sign-in email from Add Users.', user, changed });
      }
      const recipient = await approvalLink.getApprovalRecipient(id);
      const message = approvalLink.needsPasswordSetup(recipient)
        ? 'Account enabled. Send the password setup email from Add Users.'
        : 'Account activated.';
      return res.json({ message, user, changed });
    }

    if (user.status === 'pending_activation') {
      const names = await loadRoleNames(id, user.role);
      const activation = await studentActivation.resendTemporaryPassword({ ...user, ...names }, user.role);
      if (!activation.eligible) {
        return res.status(409).json({ error: 'Account is no longer awaiting activation. Refresh and try again.' });
      }
      return res.json({
        message: activation.emailSent
          ? `Account holder must complete activation. New temporary credentials were emailed and are valid for ${studentActivation.TEMPORARY_PASSWORD_TTL_HOURS} hours.`
          : `Account holder must complete activation. The email failed to send. ${activation.emailError || 'Use Resend credentials to try again.'}`,
        emailSent: activation.emailSent,
        emailError: activation.emailError,
        user,
      });
    }

    let emailSent = null;
    let emailError = null;

    if (status === 'approved') {
      // getApprovalRecipient is a focused query that includes the stored
      // password, so the service can tell a self-registered account (just
      // notify) from an uploaded one (needs a set-password link). Deliberately
      // not read from getUserById: that select feeds list endpoints, so pulling
      // the hash through it would risk leaking it to a client.
      const recipient = await approvalLink.getApprovalRecipient(user.id);
      if (recipient) {
        recipient.first_name = recipient.first_name || user.first_name || '';
        recipient.last_name = recipient.last_name || user.last_name || '';
      }
      ({ emailSent, emailError } = await approvalLink.issueAndEmailApprovalLink(recipient));
    }

    const roleLabel = ROLE_LABELS[user.role] || 'Account';
    res.json({
      message:
        status === 'approved'
          ? emailSent
            ? `${roleLabel} approved. Approval email sent.`
            : `${roleLabel} approved, but the email failed to send. ${emailError || 'Use Resend link to try again.'}`
          : 'Account deactivated.',
      emailSent,
      emailError,
      user,
    });
  } catch (err) {
    console.error('Update user status error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

// Recovery path for an approved account whose mail bounced or expired. Issues a
// brand new one-time token, which also invalidates any previous link.
const resendApprovalLink = async (req, res) => {
  try {
    const { id } = req.params;
    const recipient = await approvalLink.getApprovalRecipient(Number(id));
    if (!recipient) {
      return res.status(404).json({ error: 'User not found.' });
    }

    if (['teacher', 'coordinator'].includes(recipient.role)) {
      return res.status(409).json({ error: 'Resend staff sign-in emails from Add Users.' });
    }
    const awaitingActivation = studentActivation.supportsTemporaryActivation(recipient.role) && recipient.status === 'pending_activation';
    if (req.body?.temporaryCredentials === true && !awaitingActivation) {
      return res.status(409).json({ error: 'Account is no longer awaiting activation.' });
    }
    if (awaitingActivation) {
      const activation = await studentActivation.resendTemporaryPassword(recipient, recipient.role);
      if (!activation.eligible) {
        return res.status(409).json({ error: 'Account is no longer awaiting activation.' });
      }
      await writeAuditLog(
        req,
        'approval_email_resend',
        `Resent temporary credentials to ${recipient.email}`,
        '',
        activation.emailSent ? 'success' : 'failed',
      );
      return res.json({
        message: activation.emailSent
          ? `Temporary login credentials emailed. They are valid for ${studentActivation.TEMPORARY_PASSWORD_TTL_HOURS} hours.`
          : `The temporary password was rotated, but the email failed. ${activation.emailError || 'Check the mail settings and try again.'}`,
        emailSent: activation.emailSent,
        emailError: activation.emailError,
      });
    }

    if (!adminService.USER_STATUS_GROUPS.active.includes(recipient.status)) {
      return res.status(409).json({ error: 'Activate this account before resending the approval email.' });
    }
    const { emailSent, emailError, linkSent } = await approvalLink.resendApprovalLink(recipient);
    await writeAuditLog(
      req,
      'approval_email_resend',
      `Resent approval email to ${recipient.email}`,
      '',
      emailSent ? 'success' : 'failed',
    );

    res.json({
      message: emailSent
        ? linkSent ? 'Set-your-password link emailed.' : 'Approval email sent.'
        : `The email failed to send. ${emailError || 'Check the mail settings and try again.'}`,
      emailSent,
      emailError,
    });
  } catch (err) {
    console.error('Resend approval link error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const listPendingCoordinators = async (req, res) => {
  try {
    const coordinators = await adminService.getPendingCoordinators();
    res.json({ coordinators });
  } catch (err) {
    console.error('Pending coordinators error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const approveCoordinator = async (req, res) => {
  try {
    const { id } = req.params;
    const result = await adminService.approveCoordinator(Number(id));
    if (!result) {
      return res.status(404).json({ error: 'Pending coordinator not found.' });
    }
    const fullName = `${result.profile.first_name || ''} ${result.profile.last_name || ''}`.trim() || result.user.email;
    // Coordinators are created by Excel upload, so they normally have no
    // password yet and get a set-password link; the service call keeps that
    // decision in one place.
    const { emailSent, linkSent } = await approvalLink.issueAndEmailApprovalLink({
      ...result.user,
      first_name: result.profile.first_name,
      last_name: result.profile.last_name,
      role: 'coordinator',
    });
    await writeAuditLog(req, 'coordinator_approval', `Approved coordinator ${fullName}`);
    res.json({
      message: emailSent
        ? linkSent
          ? 'Coordinator approved. Set-your-password link emailed.'
          : 'Coordinator approved. Approval email sent.'
        : 'Coordinator approved, but the email failed to send. Resend from User Management.',
      emailSent,
      linkSent,
      user: approvalLink.publicUser(result.user),
      profile: result.profile,
    });
  } catch (err) {
    console.error('Approve coordinator error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const rejectCoordinator = async (req, res) => {
  try {
    const { id } = req.params;
    const result = await adminService.rejectCoordinator(Number(id));
    if (!result) {
      return res.status(404).json({ error: 'Pending coordinator not found.' });
    }
    const fullName = `${result.profile.first_name || ''} ${result.profile.last_name || ''}`.trim() || result.user.email;
    // A rejection must invalidate any link already issued.
    await approvalLink.revokeApprovalTokens(result.user.id);
    await writeAuditLog(req, 'coordinator_rejection', `Rejected coordinator ${fullName}`);
    res.json({ message: 'Coordinator rejected.', user: result.user, profile: result.profile });
  } catch (err) {
    console.error('Reject coordinator error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

// Coordinator Management: list all approved coordinators with their current
// student count vs. configured student limit.
const getCoordinatorManagement = async (req, res) => {
  try {
    const coordinators = await pool.query(
      `SELECT c.id, c.first_name, c.last_name, c.employee_id, c.department,
              c.designation, c.school, c.student_limit, c.strand, c.created_at,
              COALESCE(s.student_count, 0) AS student_count,
              u.email, u.status, u.phone
       FROM coordinators c
       JOIN users u ON u.id = c.user_id
       LEFT JOIN (
         SELECT tb.coordinator_id, COUNT(tbs.student_id) AS student_count
         FROM teacher_batches tb
         JOIN teacher_batch_students tbs ON tbs.teacher_batch_id = tb.id
         GROUP BY tb.coordinator_id
       ) s ON s.coordinator_id = c.id
       ORDER BY c.created_at DESC`
    );
    res.json({ coordinators: coordinators.rows });
  } catch (err) {
    console.error('Coordinator management error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

// Update a coordinator's student limit (how many students they can manage).
const updateCoordinatorStudentLimit = async (req, res) => {
  try {
    const { id } = req.params;
    const { student_limit } = req.body;

    if (student_limit === undefined || student_limit === null) {
      return res.status(400).json({ error: 'student_limit is required.' });
    }

    const limit = Number(student_limit);
    if (!Number.isInteger(limit) || limit < 0) {
      return res.status(400).json({ error: 'student_limit must be a non-negative integer.' });
    }

    // Check current student count for this coordinator.
    const currentCount = await pool.query(
      `SELECT COUNT(tbs.student_id) AS student_count
       FROM teacher_batches tb
       JOIN teacher_batch_students tbs ON tbs.teacher_batch_id = tb.id
       WHERE tb.coordinator_id = $1`,
      [Number(id)]
    );
    const currentStudents = Number(currentCount.rows[0]?.student_count || 0);

    if (limit < currentStudents) {
      return res.status(400).json({
        error: `Cannot set student limit to ${limit}. This coordinator already has ${currentStudents} student(s) assigned.`,
      });
    }

    const result = await pool.query(
      `UPDATE coordinators SET student_limit = $1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2
       RETURNING id, first_name, last_name, employee_id, student_limit`,
      [limit, Number(id)]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Coordinator not found.' });
    }

    await writeAuditLog(req, 'coordinator_student_limit_update', `Updated student limit to ${limit} for coordinator ${result.rows[0].first_name} ${result.rows[0].last_name}`);
    res.json({ message: 'Student limit updated.', coordinator: result.rows[0] });
  } catch (err) {
    console.error('Update coordinator student limit error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

// Update a coordinator's strand restriction (which strand they can manage).
// NULL / empty means the coordinator can manage all strands.
const updateCoordinatorStrand = async (req, res) => {
  try {
    const { id } = req.params;
    const { strand } = req.body;

    const normalizedStrand = strand && String(strand).trim() !== ''
      ? String(strand).trim()
      : null;

    // If setting a specific strand, make sure no student already assigned to
    // this coordinator's batches belongs to a different strand. Otherwise the
    // coordinator would be locked to a strand they already have students
    // outside of, which creates an inconsistent state.
    if (normalizedStrand) {
      const mismatched = await pool.query(
        `SELECT DISTINCT s.track_strand
         FROM teacher_batches tb
         JOIN teacher_batch_students tbs ON tbs.teacher_batch_id = tb.id
         JOIN students s ON s.id = tbs.student_id
         WHERE tb.coordinator_id = $1 AND s.track_strand IS NOT NULL
           AND s.track_strand <> $2
         LIMIT 1`,
        [Number(id), normalizedStrand]
      );
      if (mismatched.rows.length > 0) {
        return res.status(400).json({
          error: `Cannot set strand to "${normalizedStrand}". This coordinator already has students from a different strand ("${mismatched.rows[0].track_strand}") assigned to their batches. Reassign those students first or keep "All Strands".`,
        });
      }
    }

    const result = await pool.query(
      `UPDATE coordinators SET strand = $1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2
       RETURNING id, first_name, last_name, employee_id, strand`,
      [normalizedStrand, Number(id)]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Coordinator not found.' });
    }

    await writeAuditLog(req, 'coordinator_strand_update', `Updated strand to ${normalizedStrand || 'all strands'} for coordinator ${result.rows[0].first_name} ${result.rows[0].last_name}`);
    res.json({ message: 'Strand updated.', coordinator: result.rows[0] });
  } catch (err) {
    console.error('Update coordinator strand error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const updatePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current password and new password are required.' });
    }

    const mismatch = validateConfirmation(newPassword, confirmPassword);
    if (mismatch) {
      return res.status(400).json({ error: mismatch });
    }

    const problem = validatePassword(newPassword);
    if (problem) {
      return res.status(400).json({ error: problem });
    }

    const result = await adminService.updateAdminPassword(req.user.id, currentPassword, newPassword);
    if (!result) {
      return res.status(404).json({ error: 'Admin user not found.' });
    }

    await writeAuditLog(req, 'password_change', 'Admin changed their password');
    res.json({ message: 'Password updated successfully.' });
  } catch (err) {
    if (err.message === 'Current password is incorrect') {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }
    console.error('Update password error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const uploadProfilePicture = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded.' });
    }
    const result = await uploadBufferToCloudinary(req.file.buffer, 'image', req.file.originalname);
    await pool.query(
      `UPDATE admins SET photo_url = $1, updated_at = CURRENT_TIMESTAMP WHERE user_id = $2`,
      [result.secure_url, req.user.id]
    );
    await writeAuditLog(req, 'profile_photo_update', 'Admin updated profile picture');
    res.json({ message: 'Profile picture uploaded successfully.', photoUrl: result.secure_url });
  } catch (err) {
    console.error('Upload profile picture error:', err);
    res.status(500).json({ error: 'Server error during upload.' });
  }
};

const getSettings = async (req, res) => {
  try {
    const settings = await adminService.getSettings();
    if (!settings) {
      return res.status(404).json({ error: 'Settings not found.' });
    }
    res.json({ settings });
  } catch (err) {
    console.error('Get settings error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const updateSettings = async (req, res) => {
  try {
    await adminService.ensureAdminTables();
    const settings = await adminService.updateSettings(req.body, req.user.id);
    await writeAuditLog(req, 'settings_change', `System settings updated`);
    res.json({ settings });
  } catch (err) {
    console.error('Update settings error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const setMaintenanceMode = async (req, res) => {
  const { enabled, message, estimatedEnd } = req.body || {};
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled must be a boolean.' });
  }
  const end = enabled && typeof estimatedEnd === 'string' && estimatedEnd ? Date.parse(estimatedEnd) : null;
  if (enabled && estimatedEnd && (end === null || !Number.isFinite(end) || end <= Date.now())) {
    return res.status(400).json({ error: 'Choose a valid future maintenance end time.' });
  }

  try {
    await adminService.ensureAdminTables();
    await adminService.updateSettings({
      maintenance_mode: enabled,
      maintenance_message: enabled && typeof message === 'string' ? message.trim() || null : null,
      maintenance_estimated_end: end === null ? null : new Date(end).toISOString(),
      maintenance_started_at: enabled ? new Date().toISOString() : null,
    }, req.user.id);

    const status = await adminService.getMaintenanceStatus();
    await writeAuditLog(req, 'maintenance_mode', enabled ? 'Maintenance mode enabled' : 'Maintenance mode disabled');
    res.json({ maintenance: status });
  } catch (err) {
    console.error('Set maintenance mode error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const uploadLogo = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded.' });
    }
    await adminService.ensureAdminTables();
    const uploadResult = await uploadBufferToCloudinary(req.file.buffer, 'image', req.file.originalname);
    await pool.query(
      `UPDATE system_settings SET logo_url = $1, updated_by = $2, updated_at = CURRENT_TIMESTAMP WHERE id = 1`,
      [uploadResult.secure_url, req.user.id]
    );
    await writeAuditLog(req, 'settings_change', `System logo uploaded`);
    res.json({ message: 'Logo uploaded successfully.', logoUrl: uploadResult.secure_url });
  } catch (err) {
    console.error('Upload logo error:', err);
    res.status(500).json({ error: 'Server error during logo upload.' });
  }
};

function validAccessLogDates(dateFrom, dateTo) {
  return (dateFrom === undefined || dateFrom === '' || isValidManilaDate(dateFrom)) &&
    (dateTo === undefined || dateTo === '' || isValidManilaDate(dateTo)) &&
    (!dateFrom || !dateTo || dateFrom <= dateTo);
}

const getLogs = async (req, res) => {
  try {
    const { page, limit, action, role, status, module, search, dateFrom, dateTo, format, includeActions } = req.query;
    const pageNumber = Number(page ?? 1);
    const limitNumber = Number(limit ?? 10);
    if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > 2147483647 ||
        !Number.isInteger(limitNumber) || limitNumber < 1 || limitNumber > 5000 ||
        ![action, role, status, module, search, format].every((value) => value === undefined || typeof value === 'string') ||
        !validAccessLogDates(dateFrom, dateTo)) {
      return res.status(400).json({ error: 'Invalid access log filters, date range, or page.' });
    }
    const filters = {
      page: pageNumber, limit: limitNumber, action, role, status, module,
      search: search?.trim(), dateFrom, dateTo, includeActions: includeActions === '1',
    };

    if (format === 'csv' || format === 'xlsx' || format === 'pdf') {
      res.append('Access-Control-Expose-Headers', 'Content-Disposition, X-Access-Logs-Truncated');
      const { rows, truncated } = await adminService.getLogsForExport(filters);
      if (truncated) {
        res.setHeader('X-Access-Logs-Truncated', '1');
      }
      const filename = `access_logs_${dateFrom && dateFrom === dateTo ? dateFrom : nowInManilaDateOnly()}`;
      if (format === 'csv') return sendCsv(res, filename, rows);
      if (format === 'xlsx') return sendExcel(res, filename, rows);
      return sendPdf(res, filename, rows, 'Access Logs Report');
    }

    return res.json(await adminService.getLogs(filters));
  } catch (err) {
    console.error('Get logs error:', err);
    return res.status(500).json({ error: 'Could not load access logs.' });
  }
};

const deleteLog = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
      return res.status(400).json({ error: 'Invalid access log ID.' });
    }
    const result = await adminService.deleteLog(id);

    if (result.deleted === 0) {
      return res.status(404).json({ error: 'Access log not found.' });
    }

    res.json({ message: 'Access log deleted.', deleted: result.deleted });
  } catch (err) {
    console.error('Delete log error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const deleteLogs = async (req, res) => {
  try {
    const { ids, dateFrom, dateTo } = req.body || {};

    const parsedIds = Array.isArray(ids) ? ids.map(Number) : [];
    if ((ids !== undefined && (!Array.isArray(ids) || parsedIds.some(
      (id) => !Number.isInteger(id) || id < 1 || id > 2147483647,
    ))) || !validAccessLogDates(dateFrom, dateTo)) {
      return res.status(400).json({ error: 'Invalid log IDs or date range.' });
    }

    if (parsedIds.length === 0 && !dateFrom && !dateTo) {
      return res
        .status(400)
        .json({ error: 'Provide log ids, a date range, or use the clear-all action.' });
    }

    const result = await adminService.deleteLogs({
      ids: parsedIds,
      dateFrom: dateFrom || '',
      dateTo: dateTo || '',
    });

    res.json({
      message: `${result.deleted} access log${result.deleted === 1 ? '' : 's'} deleted.`,
      deleted: result.deleted,
    });
  } catch (err) {
    console.error('Bulk delete logs error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const deleteAllLogs = async (req, res) => {
  try {
    const result = await adminService.clearAccessLogs();

    res.json({
      message: `All access logs cleared (${result.deleted} removed).`,
      deleted: result.deleted,
    });
  } catch (err) {
    console.error('Clear logs error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const getNotifications = async (req, res) => {
  try {
    await adminService.ensureAdminTables();
    await adminService.ensureCoordinatorRegistrationNotifications(req.user.id);
    const notifications = await adminService.getNotifications(req.user.id);
    res.json({ notifications });
  } catch (err) {
    console.error('Get notifications error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const markNotificationsRead = async (req, res) => {
  try {
    await adminService.markNotificationsRead(req.user.id);
    await writeAuditLog(req, 'notifications_read', 'Marked admin notifications as read');
    res.json({ message: 'Notifications marked as read.' });
  } catch (err) {
    console.error('Mark notifications read error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const deleteNotification = async (req, res) => {
  try {
    const { id } = req.params;
    const result = await adminService.deleteNotification(req.user.id, id);

    if (result.deleted === 0) {
      return res.status(404).json({ error: 'Notification not found.' });
    }

    res.json({ message: 'Notification deleted.', deleted: result.deleted });
  } catch (err) {
    console.error('Delete notification error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const deleteAllNotifications = async (req, res) => {
  try {
    const result = await adminService.deleteAllNotifications(req.user.id);

    res.json({
      message: `All notifications cleared (${result.deleted} removed).`,
      deleted: result.deleted,
    });
  } catch (err) {
    console.error('Delete all notifications error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const getReport = async (req, res) => {
  try {
    const { type } = req.params;
    const { format = 'json' } = req.query;
    const rows = await adminService.getReport(type);

    if (format === 'csv') {
      return sendCsv(res, `${type}_report`, rows);
    }
    if (format === 'xlsx') {
      return sendExcel(res, `${type}_report`, rows);
    }
    if (format === 'pdf') {
      return sendPdf(res, `${type}_report`, rows, `${type.charAt(0).toUpperCase() + type.slice(1)} Report`);
    }

    await writeAuditLog(req, 'report_view', `Viewed ${type} report`);
    res.json({ report: rows, count: rows.length });
  } catch (err) {
    console.error('Get report error:', err);
    if (err.message === 'Unknown report type') {
      return res.status(400).json({ error: 'Unknown report type.' });
    }
    res.status(500).json({ error: 'Server error.' });
  }
};


const getImmersionPeriods = async (req, res) => {
  try {
    const periods = await adminService.getImmersionPeriods();
    res.json({ periods });
  } catch (err) {
    console.error('Get immersion periods error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const createImmersionPeriod = async (req, res) => {
  try {
    const period = await adminService.createImmersionPeriod(req.body, req.user.id);
    await writeAuditLog(req, 'immersion_period_create', `Created immersion period: ${period.period_name}`);
    res.status(201).json({ period });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('Create immersion period error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const updateImmersionPeriod = async (req, res) => {
  try {
    const period = await adminService.updateImmersionPeriod(positiveId(req.params.id), req.body);
    await writeAuditLog(req, 'immersion_period_update', `Updated immersion period: ${period.period_name}`);
    res.json({ period });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('Update immersion period error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const deleteImmersionPeriod = async (req, res) => {
  try {
    await adminService.deleteImmersionPeriod(positiveId(req.params.id));
    await writeAuditLog(req, 'immersion_period_delete', `Deleted immersion period ID: ${req.params.id}`);
    res.json({ message: 'Immersion period deleted.' });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('Delete immersion period error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const getImmersionAccess = async (req, res) => {
  try {
    const access = await adminService.getImmersionAccess();
    res.json({ access });
  } catch (err) {
    console.error('Get immersion access error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const previewPeriodArchive = async (req, res) => {
  try {
    const periodId = positiveId(req.params.periodId);
    const preview = await periodArchiveService.previewPeriodArchive(periodId);
    if (!preview) return res.status(404).json({ error: 'Immersion period not found.' });
    res.json({ preview });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('Preview archive error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const archivePeriod = async (req, res) => {
  try {
    const periodId = positiveId(req.params.periodId);
    const result = await periodArchiveService.archivePeriod(periodId, req.user?.id);
    await writeAuditLog(req, 'immersion_period_archive', `Archived immersion period: ${result.period.period_name}`);
    res.json({ message: 'Period archived successfully.', archiveId: result.archiveId });
  } catch (err) {
    console.error('Archive period error:', err);
    if (err.message === 'Immersion period not found.') {
      return res.status(404).json({ error: err.message });
    }
    if (err.status) return res.status(err.status).json({ error: err.message });
    res.status(500).json({ error: 'Server error.' });
  }
};

const listArchivePeriods = async (req, res) => {
  try {
    const periods = await periodArchiveService.listArchivePeriods();
    res.json({ periods });
  } catch (err) {
    console.error('List archive periods error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

const getArchivePeriod = async (req, res) => {
  try {
    const archiveId = Number(req.params.archiveId);
    if (!archiveId) return res.status(400).json({ error: 'Invalid archive id.' });
    const data = await periodArchiveService.getArchivePeriod(archiveId);
    if (!data) return res.status(404).json({ error: 'Archived period not found.' });
    res.json({ archive: data });
  } catch (err) {
    console.error('Get archive period error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

module.exports = {
  getAllUsers,
  exportUsers,
  getStaffUploadAccounts,
  getUserDirectorySummary,
  getCoordinators,
  getUsersByStatus,
  createAdmin,
  createUser,
  resendStaffCredentials,
  approveStaff,
  disapproveStaff,
  archiveUser,
  getUserById,
  updateUser,
  updateUserStatus,
  resendApprovalLink,
  resetUserPassword,
  updatePassword,
  uploadProfilePicture,
  listPendingCoordinators,
  approveCoordinator,
  rejectCoordinator,
  getCoordinatorManagement,
  updateCoordinatorStudentLimit,
  updateCoordinatorStrand,
  getSettings,
  updateSettings,
  setMaintenanceMode,
  getLogs,
  deleteLog,
  deleteLogs,
  deleteAllLogs,
  getNotifications,
  markNotificationsRead,
  deleteNotification,
  deleteAllNotifications,
  getReport,
  writeAuditLog,
  ensureAdminTables,
  uploadLogo,
  sendCsv,
  sendExcel,
  sendPdf,
  getImmersionPeriods,
  createImmersionPeriod,
  updateImmersionPeriod,
  deleteImmersionPeriod,
  getImmersionAccess,
  previewPeriodArchive,
  archivePeriod,
  listArchivePeriods,
  getArchivePeriod,
};


