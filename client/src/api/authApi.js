import { mapErrorResponse } from '../utils/errors';
import { reportMaintenance } from './maintenanceApi';
import { withCsrf, ensureCsrfToken } from '../utils/csrf';
import { API_BASE } from '../config/api';
import { loginEndpoints } from '../config/login';



async function fetchJsonOrThrow(url, options) {
  try {
    const response = await fetch(url, options);

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      // A 503 from login means maintenance mode, not bad credentials, so tell
      // the app before the friendly-message mapping hides that distinction.
      if (data && data.maintenance) reportMaintenance(data);
      const { message, code } = mapErrorResponse(data);
      // The code identifies the failure (wrong password, wrong role, locked,
      // pending...) so the sign-in form can label its toast instead of showing
      // one undifferentiated message for every failure.
      throw Object.assign(new Error(message), { code, status: response.status, data });
    }
    return data;
  } catch (err) {
    // Already a mapped API error - rethrow as-is rather than running its
    // friendly text through the rules a second time.
    if (err?.status) throw err;
    const { message, code } = mapErrorResponse({ error: err.message });
    throw Object.assign(new Error(message), { code, cause: err });
  }
}

export async function loginUser(credentials) {
  const { role } = credentials;
  if (!Object.hasOwn(loginEndpoints, role)) throw new Error('Choose a valid sign-in role.');
  const url = `${API_BASE}/${loginEndpoints[role].replace(/^\/+/, '')}`;
  // Login is the first mutating request a fresh browser makes, and it may have
  // no CSRF token yet (the cookie lives on the API origin and cannot be read
  // cross-site). Fetch one before sending.
  await ensureCsrfToken({ force: true });
  const data = await fetchJsonOrThrow(url, {
    method: 'POST',
    headers: withCsrf({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    body: JSON.stringify(credentials),
  });
  if (!data.otpRequired && data.user?.role !== role) {
    throw Object.assign(new Error('This account cannot sign in on this page.'), { code: 'WRONG_ROLE_SELECTED' });
  }
  return data;
}

export async function submitLoginOtp(action, body) {
  await ensureCsrfToken();
  return fetchJsonOrThrow(`${API_BASE}/users/login/otp/${action}`, {
    method: 'POST',
    headers: withCsrf({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    body: JSON.stringify(body),
  });
}

export async function registerUser(payload) {
  const url = `${API_BASE}/users/register`;
  return fetchJsonOrThrow(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
}

async function postPasswordRecovery(action, body) {
  await ensureCsrfToken();
  return fetchJsonOrThrow(`${API_BASE}/users/${action}`, {
    method: 'POST',
    headers: withCsrf({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    body: JSON.stringify(body),
  });
}

export function forgotPassword(email) {
  return postPasswordRecovery('forgot-password', { email });
}

export async function openEmailActivation(details) {
  await ensureCsrfToken({ force: true });
  if (details.token) await submitEmailActivation('open', { prepare: true });
  return submitEmailActivation('open', details);
}

export function submitEmailActivation(action, details) {
  return postPasswordRecovery(`activation/email/${action}`, details);
}

export function resetPassword(payload) {
  return postPasswordRecovery('reset-password', payload);
}

export function verifyResetToken(token) {
  return postPasswordRecovery('verify-reset-token', { token });
}
