const crypto = require('crypto');
const pool = require('../db');
const mailer = require('../utils/mailer');
const { hashPassword } = require('../utils/hashPassword');
const { accountEmailParameters, ACCOUNT_EMAIL_ID } = require('../utils/normalizeEmail');
const { LINK_TTL_MINUTES, LINK_TTL_LABEL } = require('../utils/linkExpiry');
const { validatePassword, validateConfirmation } = require('../utils/passwordPolicy');
const { ensureLoginSchema } = require('../services/deviceSessions.service');

function getClientUrl() {
  return (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/+$/, '');
}

const FORGOT_PASSWORD_TOKEN_BYTES = 32;
const RESET_REQUEST_MESSAGE = 'If an active account matches that email, you’ll receive a password reset link.';
const INVALID_LINK = 'This reset link is invalid, has expired, or has already been used.';
const RESETTABLE_STATUS = "lower(trim(u.status)) IN ('approved', 'active')";

async function findUsableResetToken(token) {
  const { rows: [match] } = await pool.query(
    `SELECT t.user_id, u.role FROM password_reset_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token = $1 AND t.expires_at > LOCALTIMESTAMP AND ${RESETTABLE_STATUS}`,
    [token],
  );
  if (!match) {
    await pool.query('DELETE FROM password_reset_tokens WHERE token = $1 AND expires_at <= LOCALTIMESTAMP', [token]);
  }
  return match;
}

const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ error: 'Email is required.' });
    }

    const token = crypto.randomBytes(FORGOT_PASSWORD_TOKEN_BYTES).toString('hex');
    // Lock the matched account while issuing the link, so an email change can
    // invalidate it and a concurrent reset can consume all outstanding links.
    const { rows: [recipient] } = await pool.query(
      `WITH recipient AS MATERIALIZED (
         SELECT u.id, u.email, u.role FROM users u WHERE u.id = ${ACCOUNT_EMAIL_ID}
           AND (lower(u.email) = $1 OR u.email = $2) AND ${RESETTABLE_STATUS}
         FOR NO KEY UPDATE
       ), issued AS (
         INSERT INTO password_reset_tokens (user_id, token, expires_at)
         SELECT id, $3, LOCALTIMESTAMP + make_interval(mins => $4) FROM recipient
         RETURNING user_id
       )
       SELECT recipient.email, recipient.role FROM recipient JOIN issued ON issued.user_id = recipient.id`,
      [...accountEmailParameters(email), token, LINK_TTL_MINUTES],
    );
    if (!recipient) return res.json({ message: RESET_REQUEST_MESSAGE });

    const params = new URLSearchParams({ token, role: recipient.role });
    const resetLink = `${getClientUrl()}/set-password?${params}`;

    const subject = 'Password Reset Instructions';
    const safeLink = mailer.escapeHtml(resetLink);
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #2a5298;">Password Reset Request</h2>
        <p>Hello,</p>
        <p>You recently requested to reset your password for the Work Immersion Monitoring System.</p>
        <p>Click the button below to set a new password. This link is valid for ${LINK_TTL_LABEL} and can be used only once.</p>
        <p style="text-align: center; margin: 24px 0;">
          <a href="${safeLink}" style="background: #3b82f6; color: #fff; text-decoration: none; padding: 12px 24px; border-radius: 8px; display: inline-block;">Set New Password</a>
        </p>
        <p style="color: #666; font-size: 12px;">If the button does not work, copy this address into your browser:<br />
          ${safeLink}</p>
        <p>If you did not request a password reset, you can safely ignore this email.</p>
        <p style="color: #666; font-size: 12px;">Marinduque National High School - Work Immersion Office</p>
      </div>
    `;

    // Sent through the shared mailer, which picks the HTTPS provider when one
    // is configured - the host this is deployed on blocks outbound SMTP.
    try {
      const { sent, reason } = await mailer.sendMail({
        to: recipient.email,
        subject,
        html,
        text: `Reset your Work Immersion password: ${resetLink}\n\nThis link is valid for ${LINK_TTL_LABEL} and can be used only once.\n\nIf you did not request a password reset, you can safely ignore this email.`,
      });
      if (!sent) console.error('Failed to send password reset email:', reason);
    } catch (error) {
      console.error('Failed to send password reset email:', error.message);
    }

    return res.json({ message: RESET_REQUEST_MESSAGE });
  } catch (err) {
    console.error('Forgot password error:', err);
    return res.status(500).json({ error: 'Server error while processing your request.' });
  }
};

const resetPassword = async (req, res) => {
  try {
    const { token, password, confirmPassword } = req.body;

    if (!token) {
      return res.status(400).json({ error: 'Reset token is required.' });
    }

    if (!password) {
      return res.status(400).json({ error: 'Password is required.' });
    }

    const problem = validatePassword(password);
    if (problem) {
      return res.status(400).json({ error: problem });
    }

    const mismatch = validateConfirmation(password, confirmPassword);
    if (mismatch) {
      return res.status(400).json({ error: mismatch });
    }

    const tokenRow = await findUsableResetToken(token);
    if (!tokenRow) return res.status(401).json({ error: INVALID_LINK });

    const hashedPassword = await hashPassword(password);
    await ensureLoginSchema();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [tokenRow.user_id]);
      const consumed = await client.query(`DELETE FROM password_reset_tokens
        WHERE token = $1 AND user_id = $2 AND expires_at > clock_timestamp()::timestamp
        RETURNING user_id`, [token, tokenRow.user_id]);
      if (!consumed.rowCount) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: INVALID_LINK });
      }

      const updateResult = await client.query(
        `UPDATE users u
         SET password = $1,
             temporary_password_expires_at = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2 AND ${RESETTABLE_STATUS}
         RETURNING id`,
        [hashedPassword, tokenRow.user_id],
      );
      if (updateResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: INVALID_LINK });
      }

      await client.query('DELETE FROM password_reset_tokens WHERE user_id = $1', [tokenRow.user_id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    return res.json({ message: 'Password set successfully. You can now log in.' });
  } catch (err) {
    console.error('Reset password error:', err);
    return res.status(500).json({ error: 'Server error while resetting password.' });
  }
};

const verifyResetToken = async (req, res) => {
  try {
    const { token } = req.body;

    if (!token) {
      return res.status(400).json({ error: 'Reset token is required.' });
    }

    const match = await findUsableResetToken(token);
    if (!match) return res.status(401).json({ error: INVALID_LINK });
    return res.json({ valid: true, role: match.role });
  } catch (err) {
    console.error('Verify reset token error:', err);
    return res.status(500).json({ error: 'Server error while verifying token.' });
  }
};

module.exports = {
  forgotPassword,
  resetPassword,
  verifyResetToken,
};
