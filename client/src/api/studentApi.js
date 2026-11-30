import { API_BASE } from '../config/api';

const FORM_BASE = API_BASE.replace(/\/api$/, '');

function getToken() {
  return localStorage.getItem('wim-token') || '';
}

async function apiFetch(path, options = {}) {
  const token = getToken();
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}/student${path}`, {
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

export async function getMyRequirements() {
  return apiFetch('/requirements/me');
}

export async function updateMyRequirements(data) {
  return apiFetch('/requirements/me', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export function updateMyPartnerPreference(preferred_partner_institution_id) {
  return apiFetch('/requirements/me/partner-preference', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preferred_partner_institution_id }),
  });
}

export async function submitMyRequirements() {
  return apiFetch('/requirements/me/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
}

export async function getMySubmissionStatus() {
  return apiFetch('/requirements/me/status');
}

export async function getMyProgress() {
  return apiFetch('/progress');
}

export async function getMyJourney(signal) {
  return apiFetch('/journey', { signal });
}

export async function getMyPlacementInfo(signal) {
  return apiFetch('/placement/me', { signal });
}

export async function getMyCertificate() {
  const token = getToken();
  const res = await fetch(`${API_BASE}/certificate/me`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: 'include',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.message || 'Request failed.');
  }
  return data;
}

export async function downloadMyCertificate(certificateId) {
  const token = getToken();
  const query = certificateId == null ? '' : `?certificateId=${encodeURIComponent(certificateId)}`;
  const res = await fetch(`${API_BASE}/certificate/me/download${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: 'include',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error(data.error || data.message || 'Certificate download failed.'), { status: res.status });
  }
  if (!res.headers.get('content-type')?.startsWith('application/pdf')) {
    throw new Error('The download did not return a PDF. Please try again.');
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  return {
    blob,
    filename: match?.[1] || 'Certificate.pdf',
  };
}

export async function uploadMyDocument(files, documentCode) {
  const token = getToken();
  const fd = new FormData();
  for (const file of files) {
    const type = file.type || (/\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg');
    fd.append('file', file.type ? file : new Blob([file], { type }), file.name);
  }
  fd.append('document_code', documentCode);
  const res = await fetch(`${API_BASE}/student/documents/me/upload`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: 'include',
    body: fd,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.message || 'Upload failed.');
  }
  return data;
}

export async function deleteMyDocument(docId) {
  return apiFetch(`/documents/me/${docId}`, { method: 'DELETE' });
}

export function documentFileUrl(filePath) {
  if (!filePath) return '';
  return `${FORM_BASE}/${filePath}`;
}
