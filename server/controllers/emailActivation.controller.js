const { randomBytes } = require('node:crypto');
const { withActivationLink } = require('../services/temporarySignInLink.service');
const { supportsTemporaryActivation } = require('../services/studentActivation.service');
const sessions = require('../services/deviceSessions.service');
const { hashToken } = require('../utils/tokenStore');
const { hashPassword } = require('../utils/hashPassword');
const { validatePassword, validateConfirmation } = require('../utils/passwordPolicy');
const { getRefreshCookieOptions } = require('../utils/refreshCookie');
const { sendLoginError } = require('../utils/loginErrors');
const { activateAccount, completeLogin, loginAccessBlock } = require('./user.controller');
const { saveTermsAcceptance } = require('./terms.controller');

const setupCookie = () => process.env.NODE_ENV === 'production' ? '__Host-accountSetup' : 'accountSetup';
const cookieOptions = () => ({ ...getRefreshCookieOptions(), path: '/' });
const expired = 'This setup link has expired, was replaced, or was opened in another browser. Try the newest link in your original browser. You can also sign in with the newest temporary password, or use your permanent password if setup is complete.';
const matchesSetup = (req, link) => req.body?.setupId === String(link.id);

function withSetup(req, browser, operation) {
  if (!browser) return null;
  return withActivationLink(req.cookies[setupCookie()], browser, false, (db, user, link) =>
    matchesSetup(req, link) && supportsTemporaryActivation(user.role) ? operation(db, user, link) : null);
}

function endpoint(operation) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.cookies?.csrfToken) return res.status(403).json({ error: 'Allow cookies in your browser and open the link again.' });
    try {
      return await operation(req, res, sessions.browserToken(req));
    } catch (error) {
      console.error('Email activation failed:', error.code || error.name);
      return res.status(503).json({ error: 'Account setup could not continue. Try again.' });
    }
  };
}

const open = endpoint(async (req, res, browser) => {
  if (req.body?.prepare === true) {
    if (!browser) sessions.setBrowserCookie(res, randomBytes(32).toString('base64url'));
    return res.json({ ready: true });
  }
  if (!browser) return res.status(403).json({ error: 'Allow cookies in your browser and open the link again.' });

  const { token, role } = req.body ?? {};
  const claim = token !== undefined;
  const result = await withActivationLink(claim ? token : req.cookies[setupCookie()], browser, claim, async (db, user, link) => {
    if (!supportsTemporaryActivation(user.role) || (role && user.role !== role) || (!claim && !matchesSetup(req, link))) return { error: expired };
    const blocked = await loginAccessBlock(user.role, db);
    if (blocked) return { blocked };
    return { setupId: String(link.id), role: user.role, termsAccepted: Boolean(user.terms_accepted) };
  });
  if (result?.blocked) return sendLoginError(res, result.blocked.code, result.blocked.context, result.blocked.extra);
  if (!result || result.error) return res.status(400).json({ error: expired });
  if (claim) res.cookie(setupCookie(), token, { ...cookieOptions(), maxAge: result.maxAge });
  return res.json({ setupId: result.setupId, role: result.role, termsAccepted: result.termsAccepted });
});

const acceptTerms = endpoint(async (req, res, browser) => {
  const result = await withSetup(req, browser, (db, user) => saveTermsAcceptance(db, user.id));
  if (!result) return res.status(400).json({ error: expired });
  return res.json({ termsAccepted: true });
});

const cancel = endpoint(async (req, res, browser) => {
  const result = await withSetup(req, browser, (db, _user, link) =>
    db.query('DELETE FROM password_reset_tokens WHERE id = $1', [link.id]));
  if (result) res.clearCookie(setupCookie(), cookieOptions());
  return res.json({ cancelled: true });
});

const finish = endpoint(async (req, res, browser) => {
  const { password, confirmPassword } = req.body ?? {};
  const problem = validatePassword(password) || validateConfirmation(password, confirmPassword);
  if (problem) return res.status(400).json({ error: problem });

  const result = await withSetup(req, browser, async (db, user) => {
    if (!user.terms_accepted) return { error: 'Accept the Terms and Agreement before setting your permanent password.' };
    const blocked = await loginAccessBlock(user.role, db);
    if (blocked) return { blocked };
    const activated = await activateAccount(db, user, await hashPassword(password));
    if (!activated) return null;
    // The single-use email link proved mailbox access. Start a fresh session without trusting this browser for future sign-ins.
    const session = await sessions.createSession(db, { ...user, ...activated }, req, hashToken(browser), {
      method: 'otp', flags: ['email_activation'],
    });
    return { user: activated, session };
  });
  if (result?.blocked) return sendLoginError(res, result.blocked.code, result.blocked.context, result.blocked.extra);
  if (result?.error) return res.status(403).json({ error: result.error });
  if (!result) return res.status(400).json({ error: expired });
  res.clearCookie(setupCookie(), cookieOptions());
  sessions.sendSessionCookies(res, result.session, browser);
  return completeLogin(req, res, result.user, result.session);
});

module.exports = { open, acceptTerms, cancel, finish };
