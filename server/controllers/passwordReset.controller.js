const crypto = require('crypto');
const pool = require('../db');
const mailer = require('../utils/mailer');
const { hashPassword } = require('../utils/hashPassword');
const { normalizeEmail } = require('../utils/normalizeEmail');
const { LINK_TTL_MINUTES, LINK_TTL_LABEL } = require('../utils/linkExpiry');
const { validatePassword, validateConfirmation } = require('../utils/passwordPolicy');
const { ensureLoginSchema } = require('../services/deviceSessions.service');

function getClientUrl() {
  return process.env.CLIENT_URL || 'http://localhost:5173';
}

const FORGOT_PASSWORD_TOKEN_BYTES = 32;
// Same three-day window as the approval link - both are redeemed on the same
// /set-password?token= page. See utils/linkExpiry.js.
const FORGOT_PASSWORD_TOKEN_TTL_MINUTES = LINK_TTL_MINUTES;

const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ error: 'Email is required.' });
    }

    // Same canonical form login and registration use, so the reset link is
    // found no matter how the address was typed.
    const trimmedEmail = normalizeEmail(email);

    const result = await pool.query(
      `SELECT id, role, status FROM users WHERE email = $1`,
      [trimmedEmail]
    );

    // Always respond the same way whether or not the user exists, to avoid
    // leaking which emails are registered.
    if (result.rows.length === 0) {
      return res.json({
        message: 'If an accepted account exists for that email, a password reset link has been sent.',
      });
    }

    const user = result.rows[0];

    // Only accepted (approved/active) accounts can reset their password.
    if (!['approved', 'active'].includes(String(user.status || '').toLowerCase())) {
      return res.json({
        message: 'If an accepted account exists for that email, a password reset link has been sent.',
      });
    }

    const token = crypto.randomBytes(FORGOT_PASSWORD_TOKEN_BYTES).toString('hex');
    const expiresAt = new Date(Date.now() + FORGOT_PASSWORD_TOKEN_TTL_MINUTES * 60 * 1000);

    await pool.query(
      `INSERT INTO password_reset_tokens (user_id, token, expires_at)
       VALUES ($1, $2, $3)`,
      [user.id, token, expiresAt]
    );

    const resetLink = `${getClientUrl()}/set-password?token=${token}`;

    let subject = 'Password Reset Instructions';
    let html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #2a5298;">Password Reset Request</h2>
        <p>Hello,</p>
        <p>You recently requested to reset your password for the Work Immersion Monitoring System.</p>
        <p>Click the button below to set a new password. This link is valid for ${LINK_TTL_LABEL} and can be used only once.</p>
        <p style="text-align: center; margin: 24px 0;">
          <a href="${resetLink}" style="background: #3b82f6; color: #fff; text-decoration: none; padding: 12px 24px; border-radius: 8px; display: inline-block;">Set New Password</a>
        </p>
        <p style="color: #666; font-size: 12px;">If the button does not work, copy this address into your browser:<br />
          ${resetLink}</p>
        <p>If you did not request a password reset, you can safely ignore this email.</p>
        <p style="color: #666; font-size: 12px;">Marinduque National High School - Work Immersion Office</p>
      </div>
    `;

    // Sent through the shared mailer, which picks the HTTPS provider when one
    // is configured - the host this is deployed on blocks outbound SMTP.
    const { sent, reason } = await mailer.sendMail({
      to: trimmedEmail,
      subject,
      html,
      text: `Reset your Work Immersion password: ${resetLink}\n\nThis link is valid for ${LINK_TTL_LABEL} and can be used only once.\n\nIf you did not request a password reset, you can safely ignore this email.`,
    });

    if (sent) {
      console.log(`Password reset email sent to ${trimmedEmail}`);
    } else {
      // The token is still created so the API stays consistent, but we don't
      // expose the email delivery failure to the client.
      console.error(`Failed to send password reset email to ${trimmedEmail}: ${reason}`);
    }

    return res.json({
      message: 'If an accepted account exists for that email, a password reset link has been sent.',
    });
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

    const tokenResult = await pool.query(
      `SELECT user_id, expires_at FROM password_reset_tokens WHERE token = $1`,
      [token]
    );

    if (tokenResult.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid or expired reset token.' });
    }

    const tokenRow = tokenResult.rows[0];

    if (new Date(tokenRow.expires_at) < new Date()) {
      await pool.query(`DELETE FROM password_reset_tokens WHERE token = $1`, [token]);
      return res.status(401).json({ error: 'Invalid or expired reset token.' });
    }

    const hashedPassword = await hashPassword(password);
    await ensureLoginSchema();

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [tokenRow.user_id]);
      const consumed = await client.query(`DELETE FROM password_reset_tokens
        WHERE token = $1 AND user_id = $2 AND expires_at > now() RETURNING user_id`, [token, tokenRow.user_id]);
      if (!consumed.rowCount) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'Invalid or expired reset token.' });
      }

      const updateResult = await client.query(
        `UPDATE users
         SET password = $1,
             temporary_password_expires_at = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2 AND status IN ('approved', 'active')
         RETURNING id`,
        [hashedPassword, tokenRow.user_id],
      );
      if (updateResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'This account cannot use password reset.' });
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

    const tokenResult = await pool.query(
      `SELECT t.expires_at, u.role FROM password_reset_tokens t JOIN users u ON u.id = t.user_id WHERE t.token = $1`,
      [token]
    );

    if (tokenResult.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid or expired reset token.' });
    }

    const tokenRow = tokenResult.rows[0];

    if (new Date(tokenRow.expires_at) < new Date()) {
      await pool.query(`DELETE FROM password_reset_tokens WHERE token = $1`, [token]);
      return res.status(401).json({ error: 'Invalid or expired reset token.' });
    }

    return res.json({ valid: true, role: tokenRow.role });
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
