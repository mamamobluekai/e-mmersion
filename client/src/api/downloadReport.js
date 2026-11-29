import { API_BASE } from '../config/api';

const exportTypes = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
};

export async function downloadReport(path, query, basename, format = 'xlsx', token) {
  const params = new URLSearchParams(query);
  params.set('format', format);
  const response = await fetch(`${API_BASE}${path}?${params}`, {
    credentials: 'include',
    cache: 'no-store',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const contentType = response.headers.get('Content-Type')?.split(';')[0].trim();
  if (!response.ok || contentType !== exportTypes[format]) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || data.message || 'Could not export this report.');
  }

  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Manila', dateStyle: 'short' }).format(new Date());
  const filename = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1]
    || `${basename}-${date}.${format}`;
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
