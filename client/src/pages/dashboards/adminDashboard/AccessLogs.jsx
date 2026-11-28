import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ScrollText,
  Search,
  X,
  Filter,
  Download,
  ChevronRight,
  AlertCircle,
  CalendarDays,
  Clock3,
  Trash2,
  Layers,
  UsersRound,
} from 'lucide-react';

import {
  getAccessLogs,
  fetchAccessLogsExport,
  deleteAccessLog,
  deleteAccessLogs,
  deleteAllAccessLogs,
} from '../../../api/adminApi';
import Pagination from '../../../components/admin/Pagination';
import { useToast } from '../../../components/admin/toastContext';
import styles from './AccessLogs.module.css';

const STATUS_OPTIONS = [
  { value: '', label: 'All Statuses' },
  { value: 'success', label: 'Success' },
  { value: 'failed', label: 'Failed' },
  { value: 'warning', label: 'Warning' },
  { value: 'info', label: 'Information' },
];

const ROLE_OPTIONS = [
  { value: '', label: 'All Roles' },
  { value: 'admin', label: 'Admin' },
  { value: 'coordinator', label: 'Coordinator' },
  { value: 'teacher', label: 'Teacher' },
  { value: 'supervisor', label: 'Supervisor' },
  { value: 'student', label: 'Student' },
];

const EXPORT_FORMATS = [
  { value: 'csv', label: 'CSV' },
  { value: 'xlsx', label: 'Excel' },
  { value: 'pdf', label: 'PDF' },
];

const DAY_LIMIT = 100;
const ALL_LIMIT = 5000;

const titleCase = (value) => {
  if (!value) return '';
  return String(value)
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
};

const statusBadgeClass = (status) => {
  switch (String(status || 'success').toLowerCase()) {
    case 'failed':
      return styles.badgeRejected;
    case 'warning':
      return styles.badgePending;
    case 'info':
      return styles.badgeReview;
    default:
      return styles.badgeApproved;
  }
};

const getInitials = (log) => {
  const name = `${log.first_name || ''} ${log.last_name || ''}`.trim();

  if (!name) return 'SYS';

  return name
    .split(' ')
    .map((part) => part.charAt(0))
    .slice(0, 2)
    .join('')
    .toUpperCase();
};

const getUserName = (log) => {
  if (!log.user_id) return 'System';
  const name = `${log.first_name || ''} ${log.last_name || ''}`.trim();
  return name || log.email || `User #${log.user_id}`;
};

const MANILA = 'Asia/Manila';
const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit', minute: '2-digit', timeZone: MANILA,
});
const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: MANILA,
});
const labelFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});

const formatTime = (value) => value ? timeFormatter.format(new Date(value)) : '-';
const dayKey = (value) => value ? dayFormatter.format(new Date(value)) : 'unknown';

function dayLabel(key) {
  if (key === 'unknown') return 'Unknown date';
  const date = new Date(`${key}T00:00:00Z`);
  const today = dayKey(new Date());
  const yesterday = new Date(`${today}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const label = labelFormatter.format(date);
  if (key === today) return `Today - ${label}`;
  if (key === yesterday.toISOString().slice(0, 10)) return `Yesterday - ${label}`;
  return label;
}

export default function AccessLogs() {
  const { showToast } = useToast();

  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);

  const [loading, setLoading] = useState(true);
  const [logsError, setLogsError] = useState('');

  const [exportFormat, setExportFormat] = useState('csv');
  const [exporting, setExporting] = useState(false);

  const [activeDay, setActiveDay] = useState(null);
  const [dayResult, setDayResult] = useState(null);
  const [dayPage, setDayPage] = useState(1);
  const [dayRevision, setDayRevision] = useState(0);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [confirm, setConfirm] = useState(null);

  // Filters for the day that is open in the modal.
  const [daySearch, setDaySearch] = useState('');
  const [dayAction, setDayAction] = useState('');
  const [dayStatus, setDayStatus] = useState('');
  const [dayRole, setDayRole] = useState('');

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setLogsError('');

    try {
      const data = await getAccessLogs({ page: 1, limit: ALL_LIMIT });

      setLogs(data.logs || []);
      setTotal(Number(data.pagination?.total) || 0);
      setTruncated(
        (Number(data.pagination?.total) || 0) > (data.logs?.length || 0),
      );
    } catch (err) {
      setLogsError(err.message || 'Unable to load access logs.');
      setTruncated(false);
      setLogs([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  // Group the current result set by calendar day.
  const groups = useMemo(() => {
    const map = new Map();

    for (const log of logs) {
      const key = dayKey(log.created_at);

      if (!map.has(key)) {
        map.set(key, { key, logs: [], users: new Set() });
      }

      const group = map.get(key);
      group.logs.push(log);
      group.users.add(log.user_id ?? 'system');
    }

    return Array.from(map.values()).map((group) => ({
      key: group.key,
      logs: group.logs,
      count: group.logs.length,
      userCount: group.users.size,
      latest: group.logs[0]?.created_at,
      earliest: group.logs[group.logs.length - 1]?.created_at,
      failedCount: group.logs.filter(
        (log) => String(log.status || '').toLowerCase() === 'failed',
      ).length,
    }));
  }, [logs]);

  const dayFilters = useMemo(() => ({
    dateFrom: activeDay, dateTo: activeDay, action: dayAction,
    status: dayStatus, role: dayRole, search: daySearch.trim(),
  }), [activeDay, dayAction, dayStatus, dayRole, daySearch]);
  const requestKey = JSON.stringify([dayFilters, dayPage, dayRevision]);
  const currentDay = dayResult?.key === requestKey ? dayResult : null;
  const dayLoading = activeDay != null && !currentDay;
  const dayLogs = currentDay?.data?.logs || [];
  const dayTotal = currentDay?.data?.pagination.total ?? 0;
  const dayError = currentDay?.error;
  const actions = dayResult?.date === activeDay ? dayResult?.data?.actions || [] : [];
  const deleting = bulkDeleting || deletingId !== null;

  useEffect(() => {
    if (!activeDay) return undefined;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const data = await getAccessLogs({ ...dayFilters, page: dayPage, limit: DAY_LIMIT, includeActions: '1' });
        if (!current) return;
        const lastPage = Math.max(1, Math.ceil(data.pagination.total / DAY_LIMIT));
        if (dayPage > lastPage) {
          setDayPage(lastPage);
          return;
        }
        setDayResult({ key: requestKey, date: activeDay, data });
      } catch (err) {
        if (current) setDayResult({ key: requestKey, date: activeDay, error: err.message });
      }
    }, dayFilters.search ? 200 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [activeDay, dayFilters, dayPage, requestKey]);

  const dayFilterCount =
    [dayAction, dayStatus, dayRole, dayFilters.search].filter(Boolean).length;

  function changeDayFilter(setFilter, value) {
    setDayPage(1);
    setFilter(value);
  }

  const handleClearDayFilters = () => {
    setDayPage(1);
    setDaySearch('');
    setDayAction('');
    setDayStatus('');
    setDayRole('');
  };

  const openDay = (key) => {
    if (key === 'unknown') return;
    setDayResult(null);
    setActiveDay(key);
    setConfirm(null);
    handleClearDayFilters();
  };

  const closeDay = () => {
    if (deleting) return;
    setActiveDay(null);
    setConfirm(null);
  };

  const handleDeleteLog = async (log) => {
    if (deleting) return;
    setDeletingId(log.id);

    try {
      await deleteAccessLog(log.id);
      setDayRevision((value) => value + 1);
      await loadLogs();
      showToast('Access log deleted.', 'success');
    } catch (err) {
      showToast(err.message || 'Failed to delete the log.', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const handleBulkDelete = async () => {
    if (deleting || !activeDay || !confirm) return;
    setBulkDeleting(true);
    try {
      const data = confirm === 'all'
        ? await deleteAllAccessLogs()
        : await deleteAccessLogs({ dateFrom: activeDay, dateTo: activeDay });
      setConfirm(null);
      setDayRevision((value) => value + 1);
      await loadLogs();
      showToast(data.message, 'success');
    } catch (err) {
      showToast(err.message || 'Failed to delete access logs.', 'error');
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleExport = async (params = {}) => {
    if (exporting) return;
    setExporting(true);
    try {
      const { blob, filename, truncated } = await fetchAccessLogsExport(exportFormat, params);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (truncated) showToast('The export contains the latest 10,000 matching records.', 'warning');
    } catch (err) {
      showToast(err.message || 'Could not export access logs.', 'error');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>

          <h1>Access Logs</h1>

          <p>
            Activity is grouped by Philippine date. Open a date to review every event
            recorded for it and remove entries you no longer need.
          </p>
        </div>
      </div>

      <div className={styles.card}>
        <div className={styles.metaBar}>
          <span className={styles.summaryText}>
            <Layers size={15} />
            {groups.length} day{groups.length === 1 ? '' : 's'} •{' '}
            {total.toLocaleString()} record{total === 1 ? '' : 's'}
            {truncated ? ' (latest 5,000 loaded)' : ''}
          </span>

          <div className={styles.exportGroup}>
            <select
              className={styles.exportSelect}
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value)}
              aria-label="Export format"
            >
              {EXPORT_FORMATS.map((format) => (
                <option key={format.value} value={format.value}>
                  {format.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              className={styles.exportBtn}
              onClick={() => handleExport()}
              disabled={loading || exporting || total === 0}
            >
              <Download size={16} />
              Export
            </button>
          </div>
        </div>

        {loading ? (
          <div className={styles.loading}>
            <div className={styles.spinner} />
            <span>Loading access logs...</span>
          </div>
        ) : logsError ? (
          <div className={styles.empty} role="alert">
            <p>{logsError}</p>
            <button type="button" className={styles.exportBtn} onClick={loadLogs}>Retry</button>
          </div>
        ) : groups.length === 0 ? (
          <div className={styles.empty}>
            <ScrollText size={40} />
            <h3>No access logs found</h3>
            <p>Activity logs will appear here once users start using the system.</p>
          </div>
        ) : (
          <div className={styles.groupList}>
            {groups.map((group) => (
              <button
                type="button"
                key={group.key}
                className={styles.groupRow}
                onClick={() => openDay(group.key)}
              >
                <div className={styles.groupIcon}>
                  <CalendarDays size={20} />
                </div>

                <div className={styles.groupMain}>
                  <strong>{dayLabel(group.key)}</strong>

                  <span className={styles.groupMeta}>
                    <span className={styles.groupMetaItem}>
                      <Layers size={13} />
                      {group.count} event{group.count === 1 ? '' : 's'}
                    </span>

                    <span className={styles.groupMetaItem}>
                      <UsersRound size={13} />
                      {group.userCount} actor{group.userCount === 1 ? '' : 's'}
                    </span>

                    <span className={styles.groupMetaItem}>
                      <Clock3 size={13} />
                      {formatTime(group.earliest)} - {formatTime(group.latest)}
                    </span>

                    {group.failedCount > 0 && (
                      <span className={styles.groupAlert}>
                        {group.failedCount} failed
                      </span>
                    )}
                  </span>
                </div>

                <div className={styles.groupPreview}>
                  {group.logs.slice(0, 3).map((log) => (
                    <span key={log.id} className={styles.previewBadge}>
                      {titleCase(log.action)}
                    </span>
                  ))}

                  {group.logs.length > 3 && (
                    <span className={styles.previewMore}>
                      +{group.logs.length - 3} more
                    </span>
                  )}
                </div>

                <span className={styles.viewButton}>
                  View logs
                  <ChevronRight size={15} />
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {activeDay && (
        <div className={styles.overlay} onClick={closeDay}>
          <div
            className={styles.detailPanel}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.panelHeader}>
              <div className={styles.panelIdentity}>
                <div className={styles.largeAvatar}>
                  <CalendarDays size={20} />
                </div>

                <div>
                  <h2>{dayLabel(activeDay)}</h2>
                  <p>
                    {dayTotal > 0
                      ? `Showing ${(dayPage - 1) * DAY_LIMIT + 1} to ${(dayPage - 1) * DAY_LIMIT + dayLogs.length} of ${dayTotal} events`
                      : dayLoading || dayError ? '' : '0 events found'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                className={styles.closeButton}
                onClick={closeDay}
                disabled={deleting}
                aria-label="Close day details"
              >
                <X size={20} />
              </button>
            </div>

            <div className={styles.panelToolbar}>
              <div className={styles.searchBox}>
                <Search size={18} />

                <input
                  placeholder="Search name, email, action or details..."
                  value={daySearch}
                  onChange={(e) => changeDayFilter(setDaySearch, e.target.value)}
                />

                {daySearch && (
                  <button
                    type="button"
                    className={styles.searchClear}
                    onClick={() => changeDayFilter(setDaySearch, '')}
                    aria-label="Clear search"
                  >
                    <X size={15} />
                  </button>
                )}
              </div>

              <select
                className={styles.filter}
                value={dayAction}
                onChange={(e) => changeDayFilter(setDayAction, e.target.value)}
                aria-label="Filter by action"
              >
                <option value="">All Actions</option>
                {actions.map((action) => (
                  <option key={action} value={action}>
                    {titleCase(action)}
                  </option>
                ))}
              </select>

              <select
                className={styles.filter}
                value={dayStatus}
                onChange={(e) => changeDayFilter(setDayStatus, e.target.value)}
                aria-label="Filter by status"
              >
                {STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>

              <select
                className={styles.filter}
                value={dayRole}
                onChange={(e) => changeDayFilter(setDayRole, e.target.value)}
                aria-label="Filter by role"
              >
                {ROLE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                className={`${styles.filterToggle} ${dayFilterCount ? styles.filterToggleActive : ''}`}
                onClick={handleClearDayFilters}
                disabled={dayFilterCount === 0}
              >
                <Filter size={16} />
                Clear
                {dayFilterCount > 0 && (
                  <span className={styles.filterCount}>{dayFilterCount}</span>
                )}
              </button>
            </div>

            <div className={styles.panelActions}>
              <div className={styles.exportGroup}>
                <select className={styles.exportSelect} value={exportFormat} aria-label="Day export format"
                  onChange={(event) => setExportFormat(event.target.value)}>
                  {EXPORT_FORMATS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
                <button type="button" className={styles.exportBtn}
                  onClick={() => handleExport(dayFilters)} disabled={dayLoading || deleting || exporting || dayTotal === 0}>
                  <Download size={16} /> Export day
                </button>
              </div>
              <button
                type="button"
                className={styles.dangerGhostBtn}
                onClick={() => setConfirm('day')}
                disabled={deleting || dayLoading || Boolean(dayError) || (dayTotal === 0 && !dayFilterCount)}
              >
                <Trash2 size={16} />
                Delete this day
              </button>

              <button
                type="button"
                className={styles.dangerBtn}
                onClick={() => setConfirm('all')}
                disabled={deleting}
              >
                <Trash2 size={16} />
                Delete all logs
              </button>
            </div>

            {dayLoading ? (
              <div className={styles.loadingPanel}>
                <div className={styles.spinner} />
                <span>Loading logs for this day...</span>
              </div>
            ) : dayError ? (
              <div className={styles.empty} role="alert">
                <p>{dayError}</p>
                <button type="button" className={styles.exportBtn} onClick={() => setDayRevision((value) => value + 1)}>Retry</button>
              </div>
            ) : dayLogs.length === 0 ? (
              <div className={styles.empty}>
                <ScrollText size={34} />
                <h3>No matching events</h3>
                <p>
                  {!dayFilterCount
                    ? 'No events are recorded for this date.'
                    : 'No events on this day match your search or filters.'}
                </p>
              </div>
            ) : (
              <div className={styles.panelBody}>
                {dayLogs.map((log) => (
                  <div className={styles.logItem} key={log.id}>
                    <div className={styles.logTime}>
                      {formatTime(log.created_at)}
                    </div>

                    <div className={styles.logUser}>
                      <div className={styles.logAvatar}>
                        {getInitials(log)}
                      </div>

                      <div className={styles.logUserText}>
                        <strong>{getUserName(log)}</strong>
                        <span>
                          {log.role ? titleCase(log.role) : 'System'}
                          {log.email ? ` • ${log.email}` : ''}
                        </span>
                      </div>
                    </div>

                    <div className={styles.logMain}>
                      <span className={styles.actionBadge}>
                        {titleCase(log.action)}
                      </span>

                      <span className={styles.logDetails}>
                        {log.details || 'No description'}
                      </span>

                      <span className={styles.logMeta}>
                        {log.module ? `${log.module} • ` : ''}
                        {log.ip_address || 'No IP'}
                        {log.device ? ` • ${log.device}` : ''}
                      </span>
                    </div>

                    <span
                      className={`${styles.badge} ${statusBadgeClass(log.status)}`}
                    >
                      {titleCase(log.status) || 'Success'}
                    </span>

                    <button
                      type="button"
                      className={styles.deleteIconBtn}
                      onClick={() => handleDeleteLog(log)}
                      disabled={deleting}
                      aria-label={`Delete log ${log.id}`}
                      title="Delete this log"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {dayTotal > DAY_LIMIT && (
              <footer className={styles.dayPagination}>
                <Pagination current={dayPage} total={dayTotal} limit={DAY_LIMIT}
                  onPageChange={(next) => { if (!deleting) setDayPage(next); }} />
              </footer>
            )}

            {confirm && (
              <div className={styles.confirmBar}>
                <AlertCircle size={18} />

                <span>
                  {confirm === 'all'
                    ? 'Delete every access log in the system? This cannot be undone.'
                    : 'Delete every event recorded on this date?'}
                </span>

                <div className={styles.confirmActions}>
                  <button
                    type="button"
                    className={styles.confirmCancel}
                    onClick={() => setConfirm(null)}
                    disabled={deleting}
                  >
                    Cancel
                  </button>

                  <button
                    type="button"
                    className={styles.confirmDelete}
                    onClick={handleBulkDelete}
                    disabled={deleting || dayLoading}
                  >
                    {bulkDeleting ? 'Deleting...' : 'Delete'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
