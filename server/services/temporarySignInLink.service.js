const { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } = require('node:crypto');
const pool = require('../db');
const { comparePassword } = require('../utils/hashPassword');

const tokenKey = () => createHmac('sha256', process.env.JWT_SECRET).update('temporary-sign-in-link:v1').digest();
// The namespace separates these digests from password reset tokens, which
// require an unprefixed 64-character hex value.
const storedToken = (token) => `temporary-sign-in:${createHash('sha256').update(token).digest('hex')}`;

async function issueTemporarySignInLink(user, password, db = pool) {
  if (!user.id || !process.env.JWT_SECRET) return null;

  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', tokenKey(), nonce);
  const encrypted = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  const token = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('hex');
  const { rowCount } = await db.query(`
    INSERT INTO password_reset_tokens (user_id, token, expires_at)
    SELECT id, $1, temporary_password_expires_at FROM users
    WHERE id = $2 AND email = $3 AND role = $4 AND status = 'pending_activation'
      AND temporary_password_expires_at > CURRENT_TIMESTAMP`, [storedToken(token), user.id, user.email, user.role]);
  return rowCount ? token : null;
}

async function redeemTemporarySignInLink(token) {
  if (typeof token !== 'string' || !/^(?:[a-f0-9]{2}){29,100}$/.test(token) || !process.env.JWT_SECRET) return null;

  let password;
  try {
    const bytes = Buffer.from(token, 'hex');
    const decipher = createDecipheriv('aes-256-gcm', tokenKey(), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    password = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }

  const { rows: [account] } = await pool.query(`
    DELETE FROM password_reset_tokens AS link USING users AS account
    WHERE link.token = $1 AND link.user_id = account.id AND link.expires_at > LOCALTIMESTAMP
      AND account.status = 'pending_activation' AND account.temporary_password_expires_at > CURRENT_TIMESTAMP
    RETURNING account.email, account.role, account.password`, [storedToken(token)]);
  if (!account || !await comparePassword(password, account.password)) return null;
  return { email: account.email, role: account.role, password };
}

module.exports = { issueTemporarySignInLink, redeemTemporarySignInLink };
