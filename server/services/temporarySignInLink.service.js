const { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } = require('node:crypto');
const pool = require('../db');
const { comparePassword } = require('../utils/hashPassword');
const { withAccount } = require('./deviceSessions.service');

const tokenKey = () => createHmac('sha256', process.env.JWT_SECRET).update('temporary-sign-in-link:v1').digest();
// The namespace separates these digests from password reset tokens, which
// require an unprefixed 64-character hex value.
const storedToken = (token) => `temporary-sign-in:${createHash('sha256').update(token).digest('hex')}`;
const claimedToken = (token, browser) => `activation-setup:${createHmac('sha256', browser).update(token).digest('hex')}`;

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

async function withActivationLink(token, browser, claim, operation) {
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

  const setupKey = claimedToken(token, browser);
  const keys = claim ? [setupKey, storedToken(token)] : [setupKey];
  const { rows: [owner] } = await pool.query('SELECT user_id FROM password_reset_tokens WHERE token = ANY($1)', [keys]);
  if (!owner) return null;

  return withAccount(owner.user_id, async (db, user) => {
    const { rows: [link] } = await db.query(`SELECT id, token,
      (EXTRACT(EPOCH FROM expires_at - LOCALTIMESTAMP) * 1000)::bigint AS remaining_ms FROM password_reset_tokens
      WHERE user_id = $1 AND token = ANY($2) AND expires_at > LOCALTIMESTAMP`, [user.id, keys]);
    if (!link || user.status !== 'pending_activation' || !(new Date(user.temporary_password_expires_at) > new Date())
      || !await comparePassword(password, user.password)) return null;

    const result = await operation(db, user, link);
    if (!claim || result?.error || result?.blocked) return result;
    if (link.token === setupKey) return { ...result, maxAge: Number(link.remaining_ms) };

    // Keep the original credential claimable only by the browser that first opened it.
    const { rows: [claimed] } = await db.query(`UPDATE password_reset_tokens
      SET token = $1, expires_at = LEAST(expires_at, LOCALTIMESTAMP + interval '30 minutes')
      WHERE id = $2 RETURNING (EXTRACT(EPOCH FROM expires_at - LOCALTIMESTAMP) * 1000)::integer AS remaining_ms`, [setupKey, link.id]);
    return { ...result, maxAge: claimed.remaining_ms };
  });
}

module.exports = { issueTemporarySignInLink, withActivationLink };
