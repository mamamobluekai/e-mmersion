import { withCsrf, methodNeedsCsrf } from '../utils/csrf';
import { API_BASE } from '../config/api';



function getToken() {
  return localStorage.getItem('wim-token') || '';
}

async function apiFetch(path, options = {}) {
  const token = getToken();
  let headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  // Echo the CSRF token on state-changing verbs so the server can verify the
  // request originated from our page (#6 CSRF).
  if (methodNeedsCsrf(options.method)) headers = withCsrf(headers);
  const res = await fetch(`${API_BASE}/users${path}`, {
    credentials: 'include',
    ...options,
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.message || 'Request failed.');
  }
  return data;
}

export async function getUserProfile() {
  return apiFetch('/profile');
}

export const getProfileChangeRequests = (signal) => apiFetch('/profile/change-requests', { signal });
export const requestProfileChange = (payload) => apiFetch('/profile/change-requests', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
});

const securityPath = '/security';
export const getAccountDevices = (signal) => apiFetch(`${securityPath}/devices`, { signal });

export function getLoginActivity({ date, device, before, signal }) {
  const query = new URLSearchParams();
  if (date) query.set('date', date);
  if (device) query.set('device', device);
  if (before) query.set('before', before);
  return apiFetch(`${securityPath}/activity?${query}`, { signal });
}

export const saveDeviceAlerts = (enabled) => apiFetch(`${securityPath}/alerts`, {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
});
export const requestDeviceCode = () => apiFetch(`${securityPath}/verification/send`, { method: 'POST' });
export const verifyDeviceCode = (code) => apiFetch(`${securityPath}/verification/confirm`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
});
export const signOutDevice = (id) => apiFetch(`${securityPath}/devices/${encodeURIComponent(id)}/logout`, { method: 'POST' });
export const removeAccountDevice = (id) => apiFetch(`${securityPath}/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const revokeAccountDeviceTrust = (id) => apiFetch(`${securityPath}/devices/${encodeURIComponent(id)}/trust`, { method: 'DELETE' });
export const signOutOtherDevices = () => apiFetch(`${securityPath}/logout-others`, { method: 'POST' });

// Revokes the refresh cookie and the access token server-side. Without this the
// token only disappears from localStorage, leaving a usable session alive until
// it expires on its own.
export async function logoutUser() {
  return apiFetch('/logout', { method: 'POST' });
}

// Records the user's one-time acceptance of the Terms and Agreement.
export async function acceptTermsAgreement() {
  return apiFetch('/terms/accept', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function setActivationPassword(password, confirmPassword) {
  return apiFetch('/activation/set-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password, confirmPassword }),
  });
}

export const setStudentActivationPassword = setActivationPassword;

export async function updateUserProfile(profile) {
  return apiFetch('/profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
}

export async function changeUserPassword(currentPassword, newPassword, confirmPassword) {
  return apiFetch('/profile/password', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
  });
}

export async function uploadUserProfilePicture(file) {
  const formData = new FormData();
  formData.append('photo', file);
  const token = getToken();
  const res = await fetch(`${API_BASE}/users/profile/picture`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: 'include',
    body: formData,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.message || 'Upload failed');
  }
  return data;
}
