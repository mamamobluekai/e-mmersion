import { mapErrorResponse } from '../utils/errors';
import { withCsrf, methodNeedsCsrf, ensureCsrfToken } from '../utils/csrf';
import { reportMaintenance } from './maintenanceApi';
import { API_BASE } from '../config/api';
import { downloadReport } from './downloadReport';

async function fetchJsonOrThrow(url, options = {}) {
  // Every mutating admin call must echo the CSRF token itself rather than
  // leaning on the global fetch interceptor, so the header is present even if
  // the interceptor was installed after this module captured `fetch`.
  const method = options.method;
  const headers = methodNeedsCsrf(method) ? withCsrf(options.headers) : options.headers;

  try {
    const response = await fetch(url, {
      credentials: 'include',
      ...options,
      headers,
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      // Surface maintenance to the app-wide listener before throwing, so the
      // user is moved off a page they can no longer use.
      if (data && data.maintenance) reportMaintenance(data);
      const { message, code } = mapErrorResponse(data);
      // `code` survives on the error so a caller can tell why something failed
      // - the login page needs it to label the toast ("Wrong password" vs
      // "Account locked" rather than one generic heading).
      throw Object.assign(new Error(message), { code, status: response.status, data });
    }
    return data;
  } catch (err) {
    // An already-mapped API error keeps its code and wording; only a genuine
    // transport failure reaches here and needs translating.
    if (err && err.status) throw err;
    const { message } = mapErrorResponse({ error: err.message });
    throw new Error(message, { cause: err });
  }
}



function authHeaders(extra = {}) {
  const token = localStorage.getItem('wim-token');
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

export function getAdminProfileChangeRequests(status, before, signal) {
  const params = new URLSearchParams({ status });
  if (before) params.set('before', before);
  return fetchJsonOrThrow(`${API_BASE}/admin/profile-change-requests?${params}`, { headers: authHeaders(), signal });
}

export function reviewAdminProfileChange(id, payload) {
  return fetchJsonOrThrow(`${API_BASE}/admin/profile-change-requests/${id}`, {
    method: 'PATCH', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(payload),
  });
}

export function fetchAdminMonitoring(role, { userId, params, signal } = {}) {
  const path = userId ? `${role}/${encodeURIComponent(userId)}` : role;
  const search = params?.toString();
  return fetchJsonOrThrow(`${API_BASE}/admin/monitoring/${path}${search ? `?${search}` : ''}`, {
    headers: authHeaders(),
    signal,
  });
}

export function fetchAdminAttendance(path, signal) {
  return fetchJsonOrThrow(`${API_BASE}/admin/student-attendance${path}`, { headers: authHeaders(), signal });
}

export async function loginAdmin(credentials) {
  // Same reason as loginUser: a fresh browser has no CSRF token in production,
  // where the cookie is on the API origin and unreadable from the app origin.
  await ensureCsrfToken({ force: true });
  return fetchJsonOrThrow(`${API_BASE}/admin/login`, {
    method: 'POST',
    headers: withCsrf({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    body: JSON.stringify(credentials),
  });
}

function loginActivityParams(filters) {
  return new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== ''));
}

export function getAdminLoginActivity(filters, signal) {
  const params = loginActivityParams(filters);
  return fetchJsonOrThrow(`${API_BASE}/admin/login-activity?${params}`, { headers: authHeaders(), signal });
}

export function exportAdminLoginActivity(filters, format) {
  const params = loginActivityParams(filters);
  params.delete('page');
  return downloadReport('/admin/login-activity', params, 'login-activity', format, localStorage.getItem('wim-token'));
}

export function updateAdminLoginAccess(view, userId, id) {
  const target = view === 'sessions' ? `sessions/${encodeURIComponent(id)}` : `devices/${encodeURIComponent(id)}/trust`;
  return fetchJsonOrThrow(`${API_BASE}/admin/login-activity/${encodeURIComponent(userId)}/${target}`, {
    method: 'DELETE', headers: authHeaders(),
  });
}

export async function logoutAdmin() {
  return fetchJsonOrThrow(`${API_BASE}/admin/logout`, {
    method: 'POST',
    headers: authHeaders(),
    credentials: 'include',
  });
}

export async function getAllUsers(params = {}) {
  const qs = new URLSearchParams(params).toString();
  return fetchJsonOrThrow(`${API_BASE}/admin/users${qs ? `?${qs}` : ''}`, { headers: authHeaders() });
}

export async function getUserDirectorySummary() {
  return fetchJsonOrThrow(`${API_BASE}/admin/users/summary`, { headers: authHeaders() });
}

export async function getCoordinators() {
  return fetchJsonOrThrow(`${API_BASE}/admin/coordinators`, { headers: authHeaders() });
}

export async function getUsersByStatus(status) {
  return fetchJsonOrThrow(`${API_BASE}/admin/users/status/${status}`, { headers: authHeaders() });
}

export async function createAdmin(admin) {
  return fetchJsonOrThrow(`${API_BASE}/admin/admins`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(admin),
  });
}

export async function createUser(user) {
  return fetchJsonOrThrow(`${API_BASE}/admin/users`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(user),
  });
}

export function getStaffUploadAccounts(params) {
  const query = new URLSearchParams(params);
  return fetchJsonOrThrow(`${API_BASE}/admin/upload/staff?${query}`, { headers: authHeaders() });
}

export function resendStaffCredentials(id) {
  return fetchJsonOrThrow(`${API_BASE}/admin/upload/resend-credentials`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ id }),
  });
}

export async function getAdminDashboard() {
  return fetchJsonOrThrow(`${API_BASE}/admin/dashboard`, { headers: authHeaders() });
}

export async function getAdminPeriodAnalytics() {
  return fetchJsonOrThrow(`${API_BASE}/admin/dashboard/period-analytics`, { headers: authHeaders() });
}

export async function getAdminProfile() {
  return fetchJsonOrThrow(`${API_BASE}/admin/profile`, { headers: authHeaders() });
}

export async function updateAdminProfile(profile) {
  return fetchJsonOrThrow(`${API_BASE}/admin/profile`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(profile),
  });
}

export async function changeAdminPassword(currentPassword, newPassword, confirmPassword) {
  return fetchJsonOrThrow(`${API_BASE}/admin/profile/password`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
  });
}

export async function uploadAdminProfilePicture(file) {
  const formData = new FormData();
  formData.append('photo', file);
  return fetch(`${API_BASE}/admin/profile/picture`, {
    method: 'POST',
    credentials: 'include',
    headers: withCsrf(authHeaders()),
    body: formData,
  }).then((res) => res.json().catch(() => ({})).then((data) => {
    if (!res.ok) {
      const { message } = mapErrorResponse(data);
      throw new Error(message);
    }
    return data;
  }));
}

export async function getUserProfile(id) {
  return fetchJsonOrThrow(`${API_BASE}/admin/users/${id}`, { headers: authHeaders() });
}

export async function updateUser(id, payload) {
  return fetchJsonOrThrow(`${API_BASE}/admin/users/${id}`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
}

export async function updateUserStatus(id, status) {
  return fetchJsonOrThrow(`${API_BASE}/admin/users/${id}/status`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ status }),
  });
}

export async function resendApprovalEmail(id, temporaryCredentials = false) {
  return fetchJsonOrThrow(`${API_BASE}/admin/users/${id}/resend-approval`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ temporaryCredentials }),
  });
}

export async function resetUserPassword(id, password) {
  return fetchJsonOrThrow(`${API_BASE}/admin/users/${id}/reset-password`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ password }),
  });
}

export async function getPendingCoordinators() {
  return fetchJsonOrThrow(`${API_BASE}/admin/coordinators/pending`, { headers: authHeaders() });
}

export async function approveCoordinator(id) {
  return fetchJsonOrThrow(`${API_BASE}/admin/coordinators/${id}/approve`, {
    method: 'PATCH',
    headers: authHeaders(),
  });
}

export async function rejectCoordinator(id) {
  return fetchJsonOrThrow(`${API_BASE}/admin/coordinators/${id}/reject`, {
    method: 'PATCH',
    headers: authHeaders(),
  });
}

export async function getCoordinatorManagement() {
  return fetchJsonOrThrow(`${API_BASE}/admin/coordinators/management`, { headers: authHeaders() });
}

export async function updateCoordinatorStudentLimit(id, studentLimit) {
  return fetchJsonOrThrow(`${API_BASE}/admin/coordinators/${id}/student-limit`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ student_limit: studentLimit }),
  });
}

export async function updateCoordinatorStrand(id, strand) {
  return fetchJsonOrThrow(`${API_BASE}/admin/coordinators/${id}/strand`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ strand: strand || null }),
  });
}

export async function getStudentStrands() {
  return fetchJsonOrThrow(`${API_BASE}/coordinator/students/strands`, { headers: authHeaders() });
}

export async function getAdminSettings() {
  return fetchJsonOrThrow(`${API_BASE}/admin/settings`, { headers: authHeaders() });
}

export async function updateAdminSettings(settings) {
  return fetchJsonOrThrow(`${API_BASE}/admin/settings`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(settings),
  });
}

export async function uploadLogo(file) {
  const formData = new FormData();
  formData.append('logo', file);
  return fetch(`${API_BASE}/admin/settings/logo`, {
    method: 'POST',
    credentials: 'include',
    headers: withCsrf(authHeaders()),
    body: formData,
  }).then((res) => res.json().catch(() => ({})).then((data) => {
    if (!res.ok) {
      const { message } = mapErrorResponse(data);
      throw new Error(message);
    }
    return data;
  }));
}

export async function getAccessLogs(params = {}) {
  const qs = new URLSearchParams(params).toString();
  return fetchJsonOrThrow(`${API_BASE}/admin/logs${qs ? `?${qs}` : ''}`, { headers: authHeaders() });
}

export async function fetchAccessLogsExport(format, params = {}) {
  const qs = new URLSearchParams({ ...params, format });
  const response = await fetch(`${API_BASE}/admin/logs?${qs}`, {
    credentials: 'include',
    headers: authHeaders(),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || 'Could not export access logs.');
  }
  const filename = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1]
    || `access_logs.${format}`;
  return {
    blob: await response.blob(),
    filename,
    truncated: response.headers.get('X-Access-Logs-Truncated') === '1',
  };
}

export async function deleteAccessLog(id) {
  return fetchJsonOrThrow(`${API_BASE}/admin/logs/${id}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
}

export async function deleteAccessLogs({ ids = [], dateFrom, dateTo } = {}) {
  return fetchJsonOrThrow(`${API_BASE}/admin/logs/bulk`, {
    method: 'DELETE',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ids, dateFrom, dateTo }),
  });
}

export async function deleteAllAccessLogs() {
  return fetchJsonOrThrow(`${API_BASE}/admin/logs/all`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
}

export async function deleteAdminNotification(id) {
  return fetchJsonOrThrow(`${API_BASE}/admin/notifications/${id}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
}

export async function deleteAllAdminNotifications() {
  return fetchJsonOrThrow(`${API_BASE}/admin/notifications`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
}

export async function getAdminNotifications() {
  return fetchJsonOrThrow(`${API_BASE}/admin/notifications`, { headers: authHeaders() });
}

export async function markNotificationsRead() {
  return fetchJsonOrThrow(`${API_BASE}/admin/notifications/read`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
  });
}

export function getReportUrl(type, format = 'json') {
  const token = localStorage.getItem('wim-token');
  const params = new URLSearchParams({ format });
  if (token) params.set('token', token);
  return `${API_BASE}/admin/reports/${type}?${params.toString()}`;
}

export async function getAdminReport(type, format = 'json') {
  return fetchJsonOrThrow(getReportUrl(type, format), { headers: authHeaders() });
}

export async function approveStaff(id) {
  return fetchJsonOrThrow(`${API_BASE}/admin/staff/${id}/approve`, { method: 'PUT', headers: authHeaders() });
}

export async function disapproveStaff(id) {
  return fetchJsonOrThrow(`${API_BASE}/admin/staff/${id}/disapprove`, { method: 'PUT', headers: authHeaders() });
}

export function setUserArchived(id, archived) {
  return fetchJsonOrThrow(`${API_BASE}/admin/users/${id}/archive`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ archived }),
  });
}

export function exportUserDirectory(params, format) {
  return downloadReport('/admin/users/export', params, 'user-directory', format, localStorage.getItem('wim-token'));
}

export function getUploadTemplateUrl(type = 'teachers') {
  const token = localStorage.getItem('wim-token');
  const qs = token ? `?token=${encodeURIComponent(token)}` : '';
  return `${API_BASE}/admin/upload/template/${type}${qs}`;
}

function uploadStaffExcel(type, file) {
  const formData = new FormData();
  formData.append('file', file);
  return fetchJsonOrThrow(`${API_BASE}/admin/upload/${type}`, {
    method: 'POST',
    headers: authHeaders(),
    body: formData,
  });
}

export function uploadTeachersExcel(file) {
  return uploadStaffExcel('teachers', file);
}

export function uploadCoordinatorsExcel(file) {
  return uploadStaffExcel('coordinators', file);
}

export async function getImmersionPeriods() {
  return fetchJsonOrThrow(`${API_BASE}/admin/immersion/periods`, { headers: authHeaders() });
}

export async function createImmersionPeriod(period) {
  return fetchJsonOrThrow(`${API_BASE}/admin/immersion/periods`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(period),
  });
}

export async function updateImmersionPeriod(id, period) {
  return fetchJsonOrThrow(`${API_BASE}/admin/immersion/periods/${id}`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(period),
  });
}

export async function deleteImmersionPeriod(id) {
  return fetchJsonOrThrow(`${API_BASE}/admin/immersion/periods/${id}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
}

export async function getImmersionAccess() {
  return fetchJsonOrThrow(`${API_BASE}/admin/immersion/access`, { headers: authHeaders() });
}

export async function previewPeriodArchive(periodId) {
  return fetchJsonOrThrow(`${API_BASE}/admin/immersion/periods/${periodId}/archive-preview`, { headers: authHeaders() });
}

export async function archiveImmersionPeriod(periodId) {
  return fetchJsonOrThrow(`${API_BASE}/admin/immersion/periods/${periodId}/archive`, {
    method: 'POST',
    headers: authHeaders(),
  });
}

export async function listArchivePeriods() {
  return fetchJsonOrThrow(`${API_BASE}/admin/archives`, { headers: authHeaders() });
}

export async function getArchivePeriod(archiveId) {
  return fetchJsonOrThrow(`${API_BASE}/admin/archives/${archiveId}`, { headers: authHeaders() });
}

export async function getAccountProblemReports(status = 'open') {
  const qs = new URLSearchParams({ status }).toString();
  return fetchJsonOrThrow(`${API_BASE}/admin/account-problems?${qs}`, { headers: authHeaders() });
}

export async function getAccountProblemReportStats() {
  return fetchJsonOrThrow(`${API_BASE}/admin/account-problems/stats`, { headers: authHeaders() });
}

export async function resolveAccountProblemReport(reportId, resolutionNote = '') {
  return fetchJsonOrThrow(`${API_BASE}/admin/account-problems/${reportId}/resolve`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ resolution_note: resolutionNote }),
  });
}

export async function archiveReportedStudent(reportId, resolutionNote = '') {
  return fetchJsonOrThrow(`${API_BASE}/admin/account-problems/${reportId}/archive-student`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ resolution_note: resolutionNote }),
  });
}

export async function getSupportReports(params = {}) {
  const qs = new URLSearchParams(params).toString();
  return fetchJsonOrThrow(`${API_BASE}/support/reports${qs ? `?${qs}` : ''}`, {
    headers: authHeaders(),
  });
}

export async function getSupportReportStats() {
  return fetchJsonOrThrow(`${API_BASE}/support/reports/stats`, { headers: authHeaders() });
}

export async function getSupportReport(reportId) {
  return fetchJsonOrThrow(`${API_BASE}/support/reports/${reportId}`, { headers: authHeaders() });
}

export async function updateSupportReport(reportId, updates) {
  return fetchJsonOrThrow(`${API_BASE}/support/reports/${reportId}`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(updates),
  });
}

export async function addSupportReportReply(reportId, reply) {
  return fetchJsonOrThrow(`${API_BASE}/support/reports/${reportId}/replies`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(reply),
  });
}
