const { normalizeEmail: normalizeLegacyEmail } = require('validator');

// Preserve tags outside Gmail because they can identify the stored address.
function normalizeEmail(value) {
  const email = String(value ?? '').trim();
  if (!email) return '';

  const at = email.lastIndexOf('@');
  if (at < 1) return email.toLowerCase();

  const local = email.slice(0, at);
  const domain = email.slice(at + 1).toLowerCase();

  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    // Gmail treats dots as nothing and ignores anything after a "+".
    const plus = local.split('+')[0];
    return `${plus.replace(/\./g, '').toLowerCase()}@${domain}`;
  }

  return `${local.toLowerCase()}@${domain}`;
}

function accountEmailParameters(value) {
  return [normalizeEmail(value), normalizeLegacyEmail(String(value ?? '').trim()) || null];
}

// Prefer the current address format. Older records may use mixed case or the
// address format previously applied by the sign-in validator.
const ACCOUNT_EMAIL_ID = `COALESCE(
  (SELECT id FROM users WHERE email = $1),
  (SELECT CASE WHEN count(*) = 1 THEN min(id) END FROM users WHERE lower(email) = $1),
  (SELECT id FROM users WHERE email = $2)
)`;

module.exports = { normalizeEmail, accountEmailParameters, ACCOUNT_EMAIL_ID };
