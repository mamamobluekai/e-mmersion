import { API_BASE } from '../config/api';
import { downloadReport } from './downloadReport';
import { ensureCsrfToken, methodNeedsCsrf, withCsrf } from '../utils/csrf';


function getToken() {
  return localStorage.getItem('wim-token') || '';
}

async function apiFetch(path, options = {}, scope = 'supervisor') {
  const token = getToken();
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const needsCsrf = methodNeedsCsrf(options.method || 'GET');
  if (needsCsrf) await ensureCsrfToken();
  const res = await fetch(`${API_BASE}/${scope}${path}`, {
    credentials: 'include',
    ...options,
    headers: needsCsrf ? withCsrf(headers) : headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.message || 'Request failed.');
  }
  return data;
}

export async function getSupervisorDashboard(signal, filters) {
  const query = filters ? `?${new URLSearchParams(filters)}` : '';
  return apiFetch(`/dashboard${query}`, { signal });
}

export function getSupervisorBatchArchive(signal) {
  return apiFetch('/batch-archive', { signal });
}

export function getSupervisorArchivedBatch(key, signal) {
  return apiFetch(`/batch-archive/${encodeURIComponent(key)}`, { signal });
}

export function changeSupervisorBatchArchive(action, year, keys) {
  return apiFetch('/batch-archive', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, year, keys }),
  });
}

export function reviewSupervisorBatchArchive(year, keys, signal) {
  return reviewBatchArchive('/batch-archive/review', 'supervisor', year, keys, signal);
}

export function reviewTeacherBatchArchive(year, keys, signal) {
  return reviewBatchArchive('/teacher/batch-archive/review', 'coordinator', year, keys, signal);
}

function reviewBatchArchive(path, scope, year, keys, signal) {
  return apiFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ year, keys }),
    signal,
  }, scope);
}

export function getTeacherBatchArchive(signal) {
  return apiFetch('/teacher/batch-archive', { signal }, 'coordinator');
}

export function getTeacherArchivedBatch(key, signal) {
  return apiFetch(`/teacher/batch-archive/${encodeURIComponent(key)}`, { signal }, 'coordinator');
}

export function getTeacherArchivedStudent(batchId, studentId, key) {
  return apiFetch(`/teacher/batch-archive/${encodeURIComponent(key)}/placements/${batchId}/students/${studentId}`, {}, 'coordinator');
}

export function changeTeacherBatchArchive(action, year, keys) {
  return apiFetch('/teacher/batch-archive', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, year, keys }),
  }, 'coordinator');
}

export function getWorkplaceProfile(signal) {
  return apiFetch('/workplace-profile', { signal });
}

export function saveWorkplaceProfile(details, institutionId) {
  const path = institutionId == null ? '/workplace-profile' : `/workplace-profile/institutions/${encodeURIComponent(institutionId)}`;
  return apiFetch(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(details),
  });
}

export function uploadInstitutionCover(institutionId, file) {
  const body = new FormData();
  body.append('cover', file);
  return apiFetch(`/workplace-profile/institutions/${encodeURIComponent(institutionId)}/cover`, { method: 'PUT', body });
}

// Partner Institutions
export async function getSupervisorPartnerInstitutions(signal) {
  return apiFetch('/partner-institutions', { signal });
}

export async function getSupervisorPartnerInstitutionStudents(institutionId, signal) {
  return apiFetch(`/partner-institutions/${institutionId}/students`, { signal });
}

// Legacy batches
export async function getSupervisorBatches({ includeStudents = true, signal } = {}) {
  return apiFetch(includeStudents ? '/batches' : '/batches?include_students=false', { signal });
}

// Update only the daily Time In / Time Out windows for a deployment. Total hours
// remain owned by the coordinator. Notifies the coordinator and supervisor.
export async function updateSupervisorBatchWindows(requestId, windows) {
  return apiFetch(`/batches/${requestId}/attendance-windows`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(windows),
  });
}

// Attendance of one batch's students, grouped by immersion day.
export async function getSupervisorBatchAttendance(requestId, { from, to, source, signal } = {}) {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (source) params.set('source', source);
  const qs = params.toString();
  return apiFetch(`/batches/${requestId}/attendance${qs ? `?${qs}` : ''}`, { signal });
}

export function exportSupervisorAttendance(requestId, date, format) {
  const path = `/supervisor/batches/${requestId}/attendance/export`;
  return downloadReport(path, date ? { from: date, to: date } : {}, 'student-attendance', format, getToken());
}

export function verifySupervisorAttendance(batchId, recordId) {
  return apiFetch(`/batches/${batchId}/attendance/${recordId}/verify`, { method: 'PUT' });
}

// Per-student progress: requirements completion, attendance per immersion day,
// and daily documentation per immersion day. Scoped to the supervisor server-side.
export function getSupervisorBatchProgress(batchId, signal) {
  return apiFetch(`/batches/${batchId}/progress`, { signal });
}

export function getSupervisorStudentProgress(studentId, batchId, signal) {
  return apiFetch(`/students/${studentId}/progress?batch_id=${batchId}`, { signal });
}

// Export every assigned student's progress summary as xlsx or csv.
export function exportSupervisorStudentProgress(format, batchId) {
  return downloadReport('/supervisor/students/progress/export', { batch_id: batchId }, 'student-progress', format, getToken());
}

export async function createSupervisorReportConcern(payload) {
  return apiFetch('/reports-concerns', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function getSupervisorReportsConcerns() {
  return apiFetch('/reports-concerns');
}

// Withdraw a report the supervisor filed.
export async function deleteSupervisorReportConcern(reportId) {
  return apiFetch(`/reports-concerns/${reportId}`, { method: 'DELETE' });
}

// Philippine holidays for future deployment proposals.

export async function getSupervisorHolidays() {
  return apiFetch('/holidays');
}

export async function addSupervisorHoliday(payload) {
  return apiFetch('/holidays', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function removeSupervisorHoliday(id) {
  return apiFetch(`/holidays/${id}`, { method: 'DELETE' });
}

// Shared attendance controls and records for finalized deployments.

async function attendanceFetch(path, options = {}) {
  return apiFetch(path, options, 'attendance');
}

export async function openSupervisorBatchAttendance(batchId) {
  return attendanceFetch(`/teacher/batch/${batchId}/open`, { method: 'POST' });
}

export async function closeSupervisorBatchAttendance(batchId) {
  return attendanceFetch(`/teacher/batch/${batchId}/close`, { method: 'POST' });
}

// Decide a student's time in / time out attendance appeal. Approving marks the
// appealed event as present; rejecting leaves the record untouched.
export async function reviewSupervisorAttendanceAppeal(appealId, { status, comment } = {}) {
  return attendanceFetch(`/teacher/appeals/${appealId}/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, comment: comment || null }),
  });
}

export async function getSupervisorBatchRecords(batchId, date) {
  const qs = date ? `?date=${encodeURIComponent(date)}` : '';
  return attendanceFetch(`/teacher/batch/${batchId}/records${qs}`);
}

export async function getSupervisorBatchReport(batchId) {
  return attendanceFetch(`/teacher/batch/${batchId}/report`);
}

export async function getSupervisorBatchStats(batchId, date) {
  const qs = date ? `?date=${encodeURIComponent(date)}` : '';
  return attendanceFetch(`/teacher/batch/${batchId}/stats${qs}`);
}
