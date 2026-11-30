import axios from 'axios';
import { API_BASE } from '../config/api';
import { downloadReport } from './downloadReport';

function authHeaders(token) {
  return { Authorization: `Bearer ${token}` };
}

function getToken() {
  return localStorage.getItem('wim-token') || '';
}

/* ---------------- Teacher Partner Institution ---------------- */

export async function getMyPartnerInstitutions(token, signal) {
  const res = await axios.get(`${API_BASE}/coordinator/teacher-partner-institutions/me`, {
    headers: authHeaders(token),
    signal,
  });
  return res.data;
}

export async function getTeacherInstitutionOverview(institutionId, token, signal, placementIds) {
  const res = await axios.get(`${API_BASE}/coordinator/teacher-partner-institutions/${institutionId}/overview`, {
    headers: authHeaders(token),
    signal,
    params: { placementIds: placementIds?.join(',') },
  });
  return res.data;
}

export async function getTeacherPartnerInstitution(institutionId, token, signal, placementIds) {
  const res = await axios.get(`${API_BASE}/coordinator/teacher-partner-institutions/${institutionId}`, {
    headers: authHeaders(token),
    signal,
    params: { placementIds: placementIds?.join(',') },
  });
  return res.data;
}

export async function getPartnerInstitutionStudents(institutionId, token, signal, placementIds) {
  const res = await axios.get(`${API_BASE}/coordinator/partner-institutions/${institutionId}/students`, {
    headers: authHeaders(token),
    params: { view: 'roster', placementIds: placementIds?.join(',') },
    signal,
  });
  return res.data;
}

export async function getPartnerInstitutionStudent(institutionId, batchId, studentId, token, signal) {
  const res = await axios.get(`${API_BASE}/coordinator/partner-institutions/${institutionId}/batches/${batchId}/students/${studentId}`, {
    headers: authHeaders(token),
    signal,
  });
  return res.data;
}

/* ---------------- Teacher Batch (Legacy) ---------------- */

export async function getMyTeacherBatch(token, signal) {
  const res = await axios.get(`${API_BASE}/coordinator/teacher-batches/me`, {
    headers: authHeaders(token),
    signal,
  });
  return res.data;
}

export async function getTeacherBatchStudents(batchId, token) {
  const res = await axios.get(`${API_BASE}/coordinator/teacher-batches/${batchId}/students`, {
    headers: authHeaders(token),
  });
  return res.data;
}

export async function getTeacherReportsConcerns(token, signal) {
  const res = await axios.get(`${API_BASE}/coordinator/teacher/reports-concerns`, {
    headers: authHeaders(token),
    signal,
  });
  return res.data;
}

export async function confirmReportConcern(reportId, token) {
  const res = await axios.patch(`${API_BASE}/coordinator/teacher/reports-concerns/${reportId}/confirm`, {}, {
    headers: authHeaders(token),
  });
  return res.data;
}

/* ---------------- Attendance ---------------- */

export async function getTeacherBatchStatus(batchId, token, signal) {
  const res = await axios.get(`${API_BASE}/attendance/teacher/batch/${batchId}/status`, {
    headers: authHeaders(token),
    signal,
  });
  return res.data;
}

export async function openBatchAttendance(batchId, token) {
  const res = await axios.post(`${API_BASE}/attendance/teacher/batch/${batchId}/open`, {}, {
    headers: authHeaders(token),
  });
  return res.data;
}

export async function closeBatchAttendance(batchId, token) {
  const res = await axios.post(`${API_BASE}/attendance/teacher/batch/${batchId}/close`, {}, {
    headers: authHeaders(token),
  });
  return res.data;
}

export async function getBatchConfig(batchId, token) {
  const res = await axios.get(`${API_BASE}/attendance/teacher/batch/${batchId}/config`, {
    headers: authHeaders(token),
  });
  return res.data;
}

export async function getBatchRecords(batchId, date, token) {
  const res = await axios.get(`${API_BASE}/attendance/teacher/batch/${batchId}/records`, {
    headers: authHeaders(token),
    params: date ? { date } : {},
  });
  return res.data;
}

export async function getBatchAttendanceReport(batchId, token, signal) {
  const res = await axios.get(`${API_BASE}/attendance/teacher/batch/${batchId}/report`, {
    headers: authHeaders(token),
    signal,
  });
  return res.data;
}

export function exportTeacherAttendance(batchId, token, format) {
  return downloadReport(`/attendance/teacher/batch/${batchId}/report/export`, {}, 'scheduled-attendance', format, token);
}

export async function getBatchStats(batchId, date, token) {
  const res = await axios.get(`${API_BASE}/attendance/teacher/batch/${batchId}/stats`, {
    headers: authHeaders(token),
    params: date ? { date } : {},
  });
  return res.data;
}

export async function getBatchAppeals(batchId, status, token) {
  const res = await axios.get(`${API_BASE}/attendance/teacher/batch/${batchId}/appeals`, {
    headers: authHeaders(token),
    params: status ? { status } : {},
  });
  return res.data;
}

export async function reviewAppeal(appealId, payload, token) {
  const res = await axios.post(`${API_BASE}/attendance/teacher/appeals/${appealId}/review`, payload, {
    headers: authHeaders(token),
  });
  return res.data;
}

export async function getBatchSchedules(batchId, token) {
  const res = await axios.get(`${API_BASE}/attendance/teacher/batch/${batchId}/schedules`, {
    headers: authHeaders(token),
  });
  return res.data;
}

/* ---------------- Evaluations ---------------- */

export async function getTeacherBatchEvaluations(placementIds, signal) {
  const res = await axios.get(`${API_BASE}/evaluation/teacher/my-batch`, {
    headers: authHeaders(getToken()),
    params: { placementIds: placementIds?.join(',') },
    signal,
  });
  return res.data;
}

/* ---------------- Files ---------------- */

export async function getAllFiles() {
  const res = await axios.get(`${API_BASE}/files/all`, {
    headers: authHeaders(getToken()),
  });
  return res.data;
}

export async function getFileById(id) {
  const res = await axios.get(`${API_BASE}/files/${id}`, {
    headers: authHeaders(getToken()),
  });
  return res.data;
}

/* ---------------- Documentation ---------------- */

export async function getInstitutionDailyDocSummary(institutionId, token, signal, batchId) {
  const res = await axios.get(`${API_BASE}/documentation/partner-institutions/${institutionId}/summary`, {
    headers: authHeaders(token),
    params: { batchId },
    signal,
  });
  return res.data;
}

export async function getStudentDailyDocs(params, token, signal) {
  const res = await axios.get(`${API_BASE}/documentation/daily`, {
    headers: authHeaders(token),
    params,
    signal,
  });
  return res.data;
}

export async function gradeDailyDoc(docId, payload, token) {
  const res = await axios.post(`${API_BASE}/documentation/daily/${docId}/grade`, payload, {
    headers: authHeaders(token),
  });
  return res.data;
}

export async function getDocumentationCriteria(token) {
  const res = await axios.get(`${API_BASE}/documentation/criteria`, {
    headers: authHeaders(token),
  });
  return res.data;
}

export async function saveDocumentationCriteria(criteria, token) {
  const res = await axios.put(`${API_BASE}/documentation/criteria`, { criteria }, {
    headers: authHeaders(token),
  });
  return res.data;
}

/* ---------------- Tracking / Live Map ---------------- */

export async function getBatchCurrentLocations(batchId, token, config = {}) {
  const res = await axios.get(`${API_BASE}/tracking/location/batch/${batchId}`, {
    headers: authHeaders(token),
    ...config,
  });
  return res.data;
}

export async function getStudentLocationHistory(studentId, token) {
  const res = await axios.get(`${API_BASE}/tracking/location/history/${studentId}`, {
    headers: authHeaders(token),
  });
  return res.data;
}
