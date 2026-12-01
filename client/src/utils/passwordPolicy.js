// Client mirror of server/utils/passwordPolicy.js.
//
// The server is the authority - it re-checks every password it receives - but
// validating as the user types avoids a round trip and a generic "Validation
// failed." message. Both must stay in step: the rule is 12+ characters with at
// least one uppercase letter, one lowercase letter, one digit, and one special character.

export const MIN_PASSWORD_LENGTH = 12;
export const PASSWORD_REQUIREMENTS_TEXT =
  `Use at least ${MIN_PASSWORD_LENGTH} characters, with an uppercase letter, a lowercase letter, a number, and a special character (such as ! or @).`;

const utf8 = new TextEncoder();
export const PASSWORD_RULES = [
  { key: 'length', label: `At least ${MIN_PASSWORD_LENGTH} characters`, test: (value) => Array.from(value).length >= MIN_PASSWORD_LENGTH,
    error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
  { key: 'byteLimit', label: '72 bytes or fewer', test: (value) => utf8.encode(value).length <= 72,
    error: 'Password must be 72 bytes or fewer. Some characters use more than one byte.' },
  { key: 'lowercase', label: 'Contains a lowercase letter', test: (value) => /[a-z]/.test(value), error: 'Password must include a lowercase letter.' },
  { key: 'uppercase', label: 'Contains an uppercase letter', test: (value) => /[A-Z]/.test(value), error: 'Password must include an uppercase letter.' },
  { key: 'number', label: 'Contains a number', test: (value) => /[0-9]/.test(value), error: 'Password must include a number.' },
  { key: 'special', label: 'Contains a special character (such as ! or @)', test: (value) => /[\p{P}\p{S}]/u.test(value), error: 'Password must include a special character (such as ! or @).' },
];

/**
 * @returns {string|null} null when the password is acceptable, otherwise the
 *   reason to show.
 */
export function getPasswordProblem(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return 'Password is required.';
  }

  return PASSWORD_RULES.find((rule) => !rule.test(password))?.error ?? null;
}

// True once the password satisfies every rule. Use this to enable a submit
// button; use `getPasswordProblem` when you need to say why.
export function isPasswordStrongEnough(password) {
  return getPasswordProblem(password) === null;
}

/**
 * @returns {string|null} null when the two entries agree.
 */
export function getConfirmationProblem(password, confirmPassword) {
  if (!confirmPassword) {
    return 'Please confirm your password.';
  }

  if (password !== confirmPassword) {
    return 'Passwords do not match.';
  }

  return null;
}

// Combined check for a set/change form: returns the first problem found, or
// null when the password is strong and confirmed.
export function getPasswordFormProblem(password, confirmPassword) {
  return getPasswordProblem(password) || getConfirmationProblem(password, confirmPassword);
}
