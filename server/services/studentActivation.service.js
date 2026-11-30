const pool = require('../db');
const mailer = require('../utils/mailer');
const { hashPassword } = require('../utils/hashPassword');
const { generateTemporaryPassword } = require('../utils/generatePassword');
const { withAccount, endSessions, disconnectSessions } = require('./deviceSessions.service');
const { issueTemporarySignInLink } = require('./temporarySignInLink.service');

const TEMPORARY_PASSWORD_TTL_HOURS = 72;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const issuedTimeFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Manila' });
const activationRoles = {
  student: { label: 'Student', login: 'student' },
  supervisor: { label: 'Workplace Supervisor', login: 'supervisor' },
  teacher: { label: 'Teacher', login: 'teacherandCoordinator' },
  coordinator: { label: 'Coordinator', login: 'teacherandCoordinator' },
};
const supportsTemporaryActivation = (role) => Object.hasOwn(activationRoles, role);

async function createTemporaryCredential() {
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  return { temporaryPassword, passwordHash };
}

async function sendTemporaryPasswordEmail(user, temporaryPassword, db) {
  const to = String(user?.email || '').trim();
  if (!EMAIL_REGEX.test(to)) {
    const reason = `The account email address "${to}" is missing or invalid. Correct it on the account profile, then resend.`;
    return { emailSent: false, emailError: reason };
  }

  const configError = mailer.mailConfigError();
  if (configError) return { emailSent: false, emailError: configError };

  const name = `${user.first_name || ''} ${user.last_name || ''}`.trim();
  const { label: roleLabel, login } = activationRoles[user.role];
  const safeName = mailer.escapeHtml(name);
  const safeEmail = mailer.escapeHtml(to);
  const safePassword = mailer.escapeHtml(temporaryPassword);
  const issuedAt = `${issuedTimeFormat.format(new Date())} Philippine time`;
  const clientUrl = (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/+$/, '');
  const roleQuery = login === 'teacherandCoordinator' ? `?role=${user.role}` : '';
  let loginUrl = `${clientUrl}/login/${login}${roleQuery}`;
  let loginLabel = 'Open Work Immersion';
  try {
    const token = await issueTemporarySignInLink(user, temporaryPassword, db);
    if (token) {
      loginUrl = `${clientUrl}/activate-account?role=${user.role}#activate=${token}`;
      loginLabel = 'Verify and continue';
    }
  } catch (error) {
    if (db) throw error;
    // The manual sign-in details in the email remain usable if link creation fails.
    console.error('Could not create a temporary sign-in link. Sending manual sign-in details.');
  }
  let result;
  try {
    result = await mailer.sendMail({
      to,
      subject: `Your Work Immersion ${user.role} login credentials`,
      html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #2a5298;">Your ${roleLabel} Account Is Ready</h2>
        <p>Hello${safeName ? ` <strong>${safeName}</strong>` : ''},</p>
        <p><a href="${mailer.escapeHtml(loginUrl)}">${loginLabel}</a></p>
        <p>You can also sign in manually with these credentials and verify a code by email:</p>
        <p><strong>Email:</strong> ${safeEmail}<br />
           <strong>Temporary password:</strong> ${safePassword}</p>
        <p><strong>Issued:</strong> ${issuedAt}. Use the password in your newest sign-in email. Earlier temporary passwords stop working after a successful resend.</p>
        <p>Your temporary password is valid for ${TEMPORARY_PASSWORD_TTL_HOURS} hours. After signing in,
           accept the Terms and Agreement, then create a permanent password to activate your account.</p>
        <p style="color: #666; font-size: 12px;">Marinduque National High School - Work Immersion Office</p>
      </div>
      `,
      text: [
        `Your ${roleLabel} Account Is Ready`,
        '',
        name ? `Hello ${name},` : 'Hello,',
        '',
        `${loginLabel}: ${loginUrl}`,
        'You can also sign in manually with these credentials and verify a code by email:',
        `Email: ${to}`,
        `Temporary password: ${temporaryPassword}`,
        `Issued: ${issuedAt}. Use the password in your newest sign-in email. Earlier temporary passwords stop working after a successful resend.`,
        '',
        `Your temporary password is valid for ${TEMPORARY_PASSWORD_TTL_HOURS} hours. After signing in, accept the Terms and Agreement, then create a permanent password to activate your account.`,
        '',
        'Marinduque National High School - Work Immersion Office',
      ].join('\n'),
    });
  } catch (err) {
    console.error(`Account activation email send failed for ${to}:`, err);
    return {
      emailSent: false,
      emailError: `The mail service failed: ${err.message || 'unknown sending error'}`,
    };
  }

  if (result.sent) console.log(`Account activation email sent to ${to}`);
  return {
    emailSent: result.sent,
    emailError: result.reason || (result.sent ? null : 'The mail provider did not accept the message.'),
  };
}

class StaffEmailDeliveryError extends Error {
  constructor(delivery) {
    super('Staff sign-in email was not sent.');
    this.delivery = delivery;
  }
}

async function resendTemporaryPassword(user, role = 'student') {
  if (!supportsTemporaryActivation(role)) {
    throw new Error('Temporary credential resend is not supported for this account role.');
  }

  const credential = await createTemporaryCredential();
  const staff = ['teacher', 'coordinator'].includes(role);
  const rotate = async (db) => {
    const { rows: [updated] } = await db.query(
    `UPDATE users
     SET password = $1,
         temporary_password_expires_at = CURRENT_TIMESTAMP + make_interval(hours => $2),
         login_security_version = login_security_version + 1,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $3 AND role = $4 AND status = 'pending_activation'
     RETURNING email`,
    [credential.passwordHash, TEMPORARY_PASSWORD_TTL_HOURS, user.id, role],
    );
    if (!updated) return null;
    await db.query(`DELETE FROM password_reset_tokens WHERE user_id = $1
      AND (token LIKE 'temporary-sign-in:%' OR token LIKE 'activation-setup:%')`, [user.id]);
    await db.query('DELETE FROM login_otp_verifications WHERE user_id = $1', [user.id]);
    return { email: updated.email, ended: await endSessions(db, user.id) };
  };
  const deliver = ({ email }, db) => sendTemporaryPasswordEmail({ ...user, email, role }, credential.temporaryPassword, db);

  if (staff) {
    try {
      // Serialize rotation and delivery for this account. A failed send rolls
      // back the hash, expiry, sign-in link, and session changes together.
      const result = await withAccount(user.id, async (db, current) => {
        if (current.role !== role || current.status !== 'pending_activation') return null;
        if (current.password !== user.password || current.email !== user.email) return { superseded: true };
        const updated = await rotate(db);
        if (!updated) return null;
        const delivery = await deliver(updated, db);
        if (!delivery.emailSent) throw new StaffEmailDeliveryError(delivery);
        return { ...delivery, ended: updated.ended };
      });
      if (!result) return { eligible: false };
      if (result.superseded) return { eligible: true, superseded: true };
      const { ended, ...delivery } = result;
      if (ended.length) disconnectSessions(ended);
      return { eligible: true, ...delivery };
    } catch (error) {
      if (error instanceof StaffEmailDeliveryError) return { eligible: true, ...error.delivery };
      throw error;
    }
  }

  const updated = await withAccount(user.id, rotate);
  if (!updated) return { eligible: false };
  disconnectSessions(updated.ended);
  return { eligible: true, ...await deliver(updated) };
}

module.exports = {
  TEMPORARY_PASSWORD_TTL_HOURS,
  supportsTemporaryActivation,
  createTemporaryCredential,
  sendTemporaryPasswordEmail,
  resendTemporaryPassword,
};
