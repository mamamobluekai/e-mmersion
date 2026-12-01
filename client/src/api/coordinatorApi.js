import { downloadReport } from './downloadReport';
import { API_BASE } from '../config/api';

function getToken() {
  return localStorage.getItem('wim-token') || '';
}

async function apiFetch(path, options = {}, readBody = (response) => response.json().catch(() => ({}))) {
  const token = getToken();
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}/coordinator${path}`, {
    credentials: 'include',
    ...options,
    headers,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error(data.error || data.message || 'Request failed.'), { status: res.status });
  }
  return readBody(res);
}

// `method` defaults to POST because most coordinator endpoints create. Callers
// that hit a PUT/DELETE route must pass it here rather than spreading jsonBody
// into an options object - jsonBody carries its own `method`, so spreading it
// last silently overrode the intended verb and produced a 404.
function jsonBody(body, method = 'POST') {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export async function getCoordinatorDashboard() {
  return apiFetch('/dashboard');
}

export async function getCoordinatorProfile() {
  return apiFetch('/profile');
}

function deployedStudentProgressQuery({ search, batchId, partnerId }) {
  const params = new URLSearchParams();
  if (search) params.set('search', search);
  if (batchId) params.set('batchId', batchId);
  if (partnerId) params.set('partnerId', partnerId);
  return params;
}

export function getDeployedStudentProgress(filters, signal) {
  const params = deployedStudentProgressQuery(filters);
  params.set('page', filters.page);
  return apiFetch(`/partner-deployments/monitoring?${params}`, { signal });
}

export function exportDeployedStudentProgress(filters, format) {
  return downloadCoordinatorReport('/partner-deployments/monitoring/export', deployedStudentProgressQuery(filters), 'deployed-student-progress', format);
}

export function getDeploymentStudentProgress(batchId, studentId, signal) {
  return apiFetch(`/partner-deployments/monitoring/${batchId}/students/${studentId}`, { signal });
}

/* ---------------- Student approvals ---------------- */
export function getTeacherFinishedRecords(signal) {
  return apiFetch('/teacher/finished-records', { signal });
}

export function getTeacherFinishedRecord(key, signal) {
  return apiFetch(`/teacher/finished-records/${encodeURIComponent(key)}`, { signal });
}

async function downloadRequirementArchiveFile(path, file) {
  const blob = await apiFetch(`${path}/files/${file.id}`,
    { cache: 'no-store' }, (response) => response.blob());
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name || 'requirement';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadTeacherFinishedRecordFile(key, file) {
  return downloadRequirementArchiveFile(`/teacher/finished-records/${encodeURIComponent(key)}`, file);
}

export function getCoordinatorArchive(signal) {
  return apiFetch('/immersion-archive', { signal });
}

export function changeCoordinatorArchive(selection) {
  return apiFetch('/immersion-archive', jsonBody(selection));
}

export function getCoordinatorArchivedStudent(key, signal) {
  return apiFetch(`/immersion-archive/students/${encodeURIComponent(key)}`, { signal });
}

export function downloadCoordinatorArchiveFile(key, file) {
  return downloadRequirementArchiveFile(`/immersion-archive/students/${encodeURIComponent(key)}`, file);
}

export function changeTeacherFinishedRecords(action, year, keys) {
  return apiFetch('/teacher/finished-records', jsonBody({ action, year, keys }));
}

export async function getPendingStudents(strand = 'all', activity = 'all') {
  const params = new URLSearchParams();
  if (strand && strand !== 'all') params.set('strand', strand);
  if (activity && activity !== 'all') params.set('activity', activity);
  const qs = params.toString();
  return apiFetch(`/students/pending${qs ? `?${qs}` : ''}`);
}

function studentListQuery({
  strand = 'all',
  activity = 'all',
  search = '',
  requirementsCompleted = 'all',
  deploymentStatus = 'all',
  uploadedByTeacherId = 'all',
} = {}) {
  const params = new URLSearchParams();
  if (strand && strand !== 'all') params.set('strand', strand);
  if (activity && activity !== 'all') params.set('activity', activity);
  if (search) params.set('search', search);
  if (requirementsCompleted && requirementsCompleted !== 'all') {
    params.set('requirements_completed', requirementsCompleted);
  }
  if (deploymentStatus && deploymentStatus !== 'all') {
    params.set('deployment_status', deploymentStatus);
  }
  if (uploadedByTeacherId && uploadedByTeacherId !== 'all') {
    params.set('uploaded_by_teacher_id', uploadedByTeacherId);
  }
  return params.toString();
}

export async function getAllStudents(filters) {
  const qs = studentListQuery(filters);
  return apiFetch(`/students/all${qs ? `?${qs}` : ''}`);
}

export function getStudentUploaders(signal) {
  return apiFetch('/students/uploaders', { signal });
}

export async function getSpecialNeedsStudents() {
  return apiFetch('/students/special');
}

function downloadCoordinatorReport(path, query, basename, format) {
  return downloadReport(`/coordinator${path}`, query, basename, format, getToken());
}

export function exportStudentList(filters, format) {
  return downloadCoordinatorReport('/students/all/export', studentListQuery(filters), 'student-list', format);
}

export function exportPendingStudents({ strand = 'all', activity = 'all' } = {}, format) {
  const params = new URLSearchParams();
  if (strand && strand !== 'all') params.set('strand', strand);
  if (activity && activity !== 'all') params.set('activity', activity);
  return downloadCoordinatorReport('/students/pending/export', params, 'pending-students', format);
}

export function exportSpecialStudents(search, format) {
  const params = new URLSearchParams();
  if (search.trim()) params.set('search', search.trim());
  return downloadCoordinatorReport('/students/special/export', params, 'student-support-roster', format);
}

export async function createStudentAccountReport(studentId, { reason, comments }) {
  return apiFetch(`/students/${studentId}/reports`, jsonBody({ reason, comments }));
}

export async function getStudentStrands() {
  return apiFetch('/students/strands');
}

export async function approveStudent(id) {
  return apiFetch(`/students/${id}/approve`, { method: 'PUT' });
}

export async function disapproveStudent(id) {
  return apiFetch(`/students/${id}/disapprove`, { method: 'PUT' });
}

// Mails a fresh set-password link to an already-approved student. The response
// carries `emailSent` so the coordinator can see a delivery failure.
export async function resendStudentApprovalEmail(id) {
  return apiFetch(`/students/${id}/resend-approval`, { method: 'POST' });
}

export async function updateStudentEmail(id, email) {
  return apiFetch(`/students/${id}/email`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
}

export async function deleteStudent(id) {
  return apiFetch(`/students/${id}`, { method: 'DELETE' });
}

export async function restoreStudent(id) {
  return apiFetch(`/students/${id}/restore`, { method: 'POST' });
}

export async function permanentDeleteStudent(id) {
  return apiFetch(`/students/${id}/permanent`, { method: 'DELETE' });
}

export async function getArchivedStudents() {
  return apiFetch('/students/archived');
}

export async function bulkApproveStudents(studentIds) {
  return apiFetch('/students/bulk/approve', jsonBody({ student_ids: studentIds }, 'PUT'));
}

export async function bulkDisapproveStudents(studentIds) {
  return apiFetch('/students/bulk/disapprove', jsonBody({ student_ids: studentIds }, 'PUT'));
}

export async function bulkArchiveStudents(studentIds) {
  return apiFetch('/students/bulk/archive', jsonBody({ student_ids: studentIds }, 'POST'));
}

export async function bulkRestoreStudents(studentIds) {
  return apiFetch('/students/bulk/restore', jsonBody({ student_ids: studentIds }, 'POST'));
}

export async function bulkPermanentDeleteStudents(studentIds) {
  return apiFetch('/students/bulk/permanent', jsonBody({ student_ids: studentIds }, 'DELETE'));
}

export async function uploadStudentsExcel(file) {
  const token = getToken();
  const formData = new FormData();
  formData.append('file', file);
  const res = await fetch(`${API_BASE}/coordinator/students/upload`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: 'include',
    body: formData,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.message || 'Upload failed.');
  }
  return data;
}

/* ---------------- Requirements / submissions ---------------- */
function submissionsQuery({ status = 'all', search = '', strand = '' } = {}) {
  const params = new URLSearchParams();
  if (status && status !== 'all') params.set('status', status);
  if (search) params.set('search', search);
  if (strand) params.set('strand', strand);
  return params.toString();
}

export async function listSubmissions(filters) {
  const qs = submissionsQuery(filters);
  return apiFetch(`/submissions${qs ? `?${qs}` : ''}`);
}

export function exportStudentRequirements(filters, format) {
  return downloadCoordinatorReport('/submissions/export', submissionsQuery(filters), 'student-requirements', format);
}

export async function reviewSubmission(id, { status, remarks }) {
  return apiFetch(`/submissions/${id}/review`, jsonBody({ status, remarks }));
}

export async function reviewRequirement(submissionId, documentTypeId, { status, feedback = '' }) {
  return apiFetch(
    `/submissions/${submissionId}/requirements/${documentTypeId}/review`,
    jsonBody({ status, feedback }, 'PUT'),
  );
}

export async function bulkReviewSubmissions(submissionIds, { status, remarks }) {
  return apiFetch('/submissions/bulk-review', jsonBody({ submission_ids: submissionIds, status, remarks }));
}

export async function getRequirements(studentId) {
  return apiFetch(`/requirements/${studentId}`);
}

/* ---------------- Document types (Requirements management) ---------------- */
export async function getDocumentTypes({ all = true } = {}) {
  const qs = all ? '?all=true' : '';
  return apiFetch(`/document-types${qs}`);
}

export async function createDocumentType({ name, section, description }) {
  return apiFetch('/document-types', jsonBody({ name, section, description }));
}

export async function updateDocumentType(id, { name, section, description, sort_order, is_active }) {
  return apiFetch(`/document-types/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, section, description, sort_order, is_active }),
  });
}

export async function deleteDocumentType(id) {
  return apiFetch(`/document-types/${id}`, { method: 'DELETE' });
}

export async function restoreDocumentType(id) {
  return apiFetch(`/document-types/${id}/restore`, { method: 'PUT' });
}

export async function permanentDeleteDocumentType(id) {
  return apiFetch(`/document-types/${id}/permanent`, { method: 'DELETE' });
}

/* ---------------- Teachers / Supervisors ---------------- */


/* ---------------- Partner institutions / workplace supervisors ---------------- */
export async function getPartnerInstitutions() {
  return apiFetch('/partner-institutions');
}

export async function createPartnerInstitution(institution) {
  return apiFetch('/partner-institutions', jsonBody(institution));
}

export async function updatePartnerInstitution(id, institution) {
  return apiFetch(`/partner-institutions/${id}`, jsonBody(institution, 'PUT'));
}

export async function deactivatePartnerInstitution(id) {
  return apiFetch(`/partner-institutions/${id}/deactivate`, jsonBody({}));
}

export async function reactivatePartnerInstitution(id) {
  return apiFetch(`/partner-institutions/${id}/reactivate`, jsonBody({}));
}

export async function assignPartnerSupervisor(institutionId, supervisor) {
  return apiFetch(
    `/partner-institutions/${institutionId}/supervisors`,
    jsonBody(supervisor),
  );
}

export async function updatePartnerSupervisor(institutionId, supervisorId, supervisor) {
  return apiFetch(
    `/partner-institutions/${institutionId}/supervisors/${supervisorId}`,
    jsonBody(supervisor, 'PUT'),
  );
}

export async function restorePartnerSupervisor(institutionId, supervisorId) {
  return apiFetch(
    `/partner-institutions/${institutionId}/supervisors/${supervisorId}/restore`,
    jsonBody({}),
  );
}

export async function deactivatePartnerSupervisor(institutionId, supervisorId) {
  return apiFetch(
    `/partner-institutions/${institutionId}/supervisors/${supervisorId}/deactivate`,
    jsonBody({}),
  );
}

export async function resendPartnerSupervisorActivation(institutionId, supervisorId) {
  return apiFetch(
    `/partner-institutions/${institutionId}/supervisors/${supervisorId}/resend-activation`,
    jsonBody({}),
  );
}
