// User management.
// Design system: Lexend + the RequirementsReview maroon palette.
import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Archive,
  Ban,
  Briefcase,
  CircleCheck,
  Clock3,
  Eye,
  GraduationCap,
  Power,
  PowerOff,
  School,
  Search,
  Send,
  RotateCcw,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import {
  getAllUsers,
  getUserDirectorySummary,
  resendApprovalEmail,
  setUserArchived,
  exportUserDirectory,
  updateUserStatus,
} from '../../../api/adminApi';
import Pagination from '../../../components/admin/Pagination';
import ConfirmModal from '../../../components/admin/ConfirmModal';
import UserProfileModal from '../../../components/admin/UserProfileModal';
import ExportButton from '../../../components/CoordinatorExportButton';
import { useAuth } from '../../../context/AuthContext';
import styles from './UserManagement.module.css';
import { useToast } from '../../../components/admin/toastContext';

const PAGE_SIZE = 25;

const STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'pending', label: 'Pending' },
  { value: 'inactive', label: 'Inactive' },
];

const STATUS_GROUPS = {
  approved: 'active',
  active: 'active',
  pending: 'pending',
  pending_activation: 'pending',
  disapproved: 'inactive',
};

const fullName = (row) => `${row.first_name || ''} ${row.last_name || ''}`.trim() || row.email;
const isStaff = (row) => ['teacher', 'coordinator'].includes(row?.role);
const awaitsTemporaryCredentials = (row) => ['student', 'supervisor'].includes(row.role)
  && row.status === 'pending_activation';

const ROLE_SHORTCUTS = [
  { key: 'supervisor', label: 'Supervisors', icon: Briefcase, color: '#b45309' },
  { key: 'coordinator', label: 'Coordinators', icon: UserCog, color: '#be8c3f' },
  { key: 'student', label: 'Students', icon: GraduationCap, color: '#8b1e2d' },
  { key: 'teacher', label: 'Teachers', icon: School, color: '#37568c' },
];
const ARCHIVE_VIEW = { key: '', label: 'Archived accounts', icon: Archive, color: '#596579', archived: true };
const DIRECTORY_VIEW = { key: '', label: 'User directory', icon: Users, color: '#8b1e2d' };
const ROLE_FILTERS = [...ROLE_SHORTCUTS, { key: 'admin', label: 'Administrators' }];

export default function UserManagement() {
  const { showToast } = useToast();
  const { user } = useAuth();
  const currentUserId = Number(user?.id);
  const [summary, setSummary] = useState(null);
  const [summaryError, setSummaryError] = useState('');
  const [revision, setRevision] = useState(0);
  const [archiveModal, setArchiveModal] = useState(null);
  const [statusModal, setStatusModal] = useState({ open: false, id: null, name: '', next: '' });
  // Bulk confirmations carry the whole selected id list instead of one id.
  const [bulkStatusModal, setBulkStatusModal] = useState(null);
  const [bulkArchiveModal, setBulkArchiveModal] = useState(null);
  const [profile, setProfile] = useState(null);
  const [busyAction, setBusyAction] = useState(null);
  // Bulk runs also report their own progress: n of m done.
  const [bulkProgress, setBulkProgress] = useState(null);

  const [roleModal, setRoleModal] = useState(null);
  const [bulkResult, setBulkResult] = useState(null);
  const [selected, setSelected] = useState(new Map());

  useEffect(() => {
    let current = true;
    getUserDirectorySummary().then(
      ({ summary }) => {
        if (!current) return;
        setSummary(summary);
        setSummaryError('');
      },
      () => {
        if (!current) return;
        setSummary(null);
        setSummaryError('Could not load account totals.');
      },
    );
    return () => { current = false; };
  }, [revision]);

  function refreshDirectory() {
    setRevision((current) => current + 1);
  }

  function openRoleModal(role, initialStatus = 'all') {
    setSelected(new Map());
    setBulkResult(null);
    setRoleModal({ ...role, initialStatus });
  }

  const handleStatusChange = async (id, status) => {
    setBusyAction({ kind: 'status', id });
    try {
      const resending = status === 'resend' || status === 'resend-email';
      const data = resending ? await resendApprovalEmail(id, status === 'resend') : await updateUserStatus(id, status);
      const emailFailed = data.emailSent === false;
      showToast(data.message, emailFailed ? 'error' : 'success', emailFailed ? 8000 : undefined);
      refreshUser(data.user);
    } catch (err) {
      showToast(err.message, 'error');
      refreshDirectory();
      throw err;
    } finally {
      setBusyAction(null);
    }
  };

  // ConfirmModal awaits this before closing, which is what keeps the dialog up
  // (with its spinner) for as long as the activation mail takes.
  const confirmStatusChange = async () => {
    const { id, next } = statusModal;
    await handleStatusChange(id, next);
  };

  const handleArchive = async () => {
    const { id, archived } = archiveModal;
    setBusyAction({ kind: 'archive', id });
    try {
      const result = await setUserArchived(id, archived);
      clearProcessedAccounts([id]);
      showToast(result.message, 'success');
      refreshDirectory();
    } catch (err) {
      showToast(err.message, 'error');
      refreshDirectory();
      throw err;
    } finally {
      setBusyAction(null);
    }
  };

  function refreshUser(user) {
    if (user) {
      setSelected((previous) => previous.has(user.id)
        ? new Map(previous).set(user.id, { ...previous.get(user.id), ...user })
        : previous);
    }
    refreshDirectory();
  }

  function clearProcessedAccounts(ids) {
    setSelected((previous) => {
      const next = new Map(previous);
      for (const id of ids) next.delete(id);
      return next;
    });
  }

  // Run requests sequentially to respect the mail provider's sending limits.
  async function runBulk(selection, status) {
    const { accounts } = selection;
    const results = [];
    setBulkResult(null);
    setBulkProgress({ done: 0, total: accounts.length });
    for (const [id, name] of accounts) {
      try {
        const archiveAction = status === 'archive' || status === 'restore';
        const result = archiveAction ? await setUserArchived(id, status === 'archive') : await updateUserStatus(id, status);
        results.push({
          id, name,
          status: archiveAction || result?.changed === false || (status === 'approved' && isStaff(result?.user)) ? result.message
            : result.user?.status === 'pending_activation' ? 'Awaiting activation'
            : status === 'approved' ? 'Active' : 'Inactive',
          awaitingActivation: result?.user?.status === 'pending_activation',
          emailError: result?.emailSent === false ? result.emailError || 'Email could not be sent.' : '',
        });
      } catch (error) {
        results.push({ id, name, error: error.message || 'Request failed.' });
      }
      setBulkProgress({ done: results.length, total: accounts.length });
    }
    clearProcessedAccounts(results.filter((result) => !result.error).map(({ id }) => id));
    setBulkResult(results);
    setBulkProgress(null);
    refreshDirectory();
  }

  const hasBulkWork = Boolean(bulkProgress);
  const confirmationOpen = Boolean(archiveModal || statusModal.open || bulkStatusModal || bulkArchiveModal);
  const totalUsers = summary?.total;
  const closeRoleModal = () => {
    if (!hasBulkWork) setRoleModal(null);
  };

  const actions = (row) => {
    const awaitingActivation = awaitsTemporaryCredentials(row);
    const canDeactivate = STATUS_GROUPS[row.status] === 'active' || row.status === 'pending_activation';
    const nextStatus = canDeactivate ? 'disapproved' : 'approved';
    // While this row's action is in flight its own button spins; while any row
    // is busy every other row is disabled so a second mail cannot be queued by
    // accident.
    const statusBusy = busyAction?.kind === 'status' && busyAction.id === row.id;
    const resending = statusBusy && statusModal.next === 'resend';
    const archiveBusy = busyAction?.kind === 'archive' && busyAction.id === row.id;
    const controlsBusy = Boolean(busyAction) || hasBulkWork;
    const isCurrentUser = row.id === currentUserId;
    const restore = Boolean(row.admin_archived_at);
    const archiveLabel = restore ? 'Restore account' : 'Remove account';
    const ArchiveIcon = restore ? RotateCcw : Archive;

    return (
      <div className={styles.rowActions}>
        <button
          type="button"
          className={`${styles.rowAction} ${styles.rowActionView}`}
          onClick={() => setProfile(row)}
          title="View details"
          aria-label={`View details for ${fullName(row)}`}
          disabled={controlsBusy}
        >
          <Eye size={16} strokeWidth={1.9} />
        </button>

        {!restore && !isCurrentUser && <button
          type="button"
          className={canDeactivate ? styles.rowActionWarn : styles.rowActionGood}
          onClick={() => confirmAccountAction(row, nextStatus)}
          title={canDeactivate ? 'Deactivate account' : 'Activate account'}
          aria-label={`${canDeactivate ? 'Deactivate' : 'Activate'} account for ${fullName(row)}`}
          disabled={controlsBusy}
          aria-busy={statusBusy && !resending}
        >
          {statusBusy && !resending ? (
            <span className={styles.rowSpinner} aria-hidden="true" />
          ) : canDeactivate ? (
            <PowerOff size={16} strokeWidth={1.9} />
          ) : (
            <Power size={16} strokeWidth={1.9} />
          )}
        </button>}

        {awaitingActivation && (
          <button
            type="button"
            className={`${styles.rowAction} ${styles.rowActionGood}`}
            onClick={() => confirmAccountAction(row, 'resend')}
            title="Resend sign-in email"
            aria-label={`Resend sign-in email for ${fullName(row)}`}
            disabled={controlsBusy}
            aria-busy={resending}
          >
            {resending ? <span className={styles.rowSpinner} aria-hidden="true" /> : <Send size={16} strokeWidth={1.9} />}
          </button>
        )}

        {!isCurrentUser && <button
          type="button"
          className={`${styles.rowAction} ${restore ? styles.rowActionGood : styles.rowActionWarn}`}
          onClick={() => setArchiveModal({ id: row.id, name: fullName(row), archived: !restore })}
          title={archiveLabel}
          aria-label={`${archiveLabel} for ${fullName(row)}`}
          disabled={controlsBusy}
          aria-busy={archiveBusy}
        >
          {archiveBusy ? (
            <span className={styles.rowSpinner} aria-hidden="true" />
          ) : (
            <ArchiveIcon size={16} strokeWidth={1.9} />
          )}
        </button>}
      </div>
    );
  };

  function confirmAccountAction(row, next) {
    setStatusModal({ open: true, id: row.id, name: fullName(row), next, staff: isStaff(row) });
  }

  const statCards = [
    { id: 'all', icon: Users, label: 'Users in directory', value: totalUsers, tone: 'maroon' },
    { id: 'active', icon: CircleCheck, label: 'Active', value: summary?.active, tone: 'green' },
    { id: 'pending', icon: Clock3, label: 'Pending', value: summary?.pending, tone: 'amber' },
    { id: 'inactive', icon: Ban, label: 'Inactive', value: summary?.inactive, tone: 'blue' },
  ];

  const resendCredentials = statusModal.next === 'resend';
  const resendEmail = statusModal.next === 'resend-email';
  const activate = statusModal.next === 'approved';
  const statusAction = resendCredentials ? 'Resend sign-in email'
    : resendEmail ? 'Resend approval email'
    : activate ? 'Activate account' : 'Deactivate account';
  const removing = archiveModal?.archived;
  const bulkRemoving = bulkArchiveModal?.archived;

  return (
    <div className={styles.page}>
      <section className={styles.pageHeader}>
        <div className={styles.headerCopy}>
          <h1>User Management</h1>
          <p className={styles.headerText}>
            Find users, view profiles, and manage account access.
          </p>
        </div>
        <div className={styles.bulkActions}>
          <button type="button" className={styles.bulkButton} onClick={() => openRoleModal(ARCHIVE_VIEW)}>
            <Archive size={16} aria-hidden="true" /> Archived accounts{summary ? ` (${summary.archived})` : ''}
          </button>
          <ExportButton disabled={totalUsers === 0}
            message="Choose a file format to download the user directory."
            onExport={(format) => exportUserDirectory({}, format)} />
        </div>
      </section>

      <section className={styles.statsGrid} aria-label="Account summary">
        {statCards.map((card) => (
          <StatCard
            key={card.id}
            icon={card.icon}
            label={card.label}
            value={card.value ?? '—'}
            tone={card.tone}
            onClick={() => openRoleModal(DIRECTORY_VIEW, card.id)}
          />
        ))}
      </section>
      {summaryError && (
        <p className={styles.cardText} role="alert">
          {summaryError}{' '}
          <button type="button" className={styles.bulkButton} onClick={refreshDirectory}>Retry</button>
        </p>
      )}

      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <div>
            <h2>Users by role</h2>
            <p className={styles.cardText}>
              Choose a role to search and manage its accounts.
            </p>
          </div>
          <button type="button" className={styles.bulkButton} onClick={() => openRoleModal(DIRECTORY_VIEW)}>
            <Search size={15} aria-hidden="true" /> Browse all users
          </button>
        </div>

        <div className={styles.roleGrid}>
          {ROLE_SHORTCUTS.map((role) => {
            const Icon = role.icon;
            return (
              <button
                key={role.key}
                type="button"
                className={styles.roleButton}
                style={{ '--role-accent': role.color }}
                onClick={() => openRoleModal(role)}
                aria-label={`View all ${role.label}`}
              >
                <span className={styles.roleButtonIcon} aria-hidden="true">
                  <Icon size={19} strokeWidth={1.9} />
                </span>
                <span className={styles.roleButtonCopy}>
                  <span className={styles.roleButtonLabel}>{role.label}</span>
                  <strong className={styles.roleButtonCount}>
                    {summary ? summary.roles[role.key] ?? 0 : '—'}
                  </strong>
                </span>
                <ArrowRight size={16} strokeWidth={2} className={styles.roleButtonArrow} />
              </button>
            );
          })}
        </div>
      </section>

      <ConfirmModal
        isOpen={Boolean(archiveModal)}
        title={removing ? 'Remove account' : 'Restore account'}
        message={removing
          ? `Move "${archiveModal?.name}" to the archive? They will be signed out and their records will be kept.`
          : `Return "${archiveModal?.name}" to the directory as inactive? You can activate the account separately.`}
        confirmLabel={removing ? 'Remove' : 'Restore'}
        loadingLabel={removing ? 'Removing...' : 'Restoring...'}
        isDestructive={removing}
        onConfirm={handleArchive}
        onClose={() => setArchiveModal(null)}
      />
      {roleModal && (
        <RoleUsersModal
          key={`${roleModal.label}:${roleModal.initialStatus}`}
          role={roleModal}
          currentUserId={currentUserId}
          selected={selected}
          setSelected={setSelected}
          revision={revision}
          actions={actions}
          busy={Boolean(busyAction) || hasBulkWork}
          covered={confirmationOpen || Boolean(profile)}
          bulkProgress={bulkProgress}
          bulkResult={bulkResult}
          onBulkStatus={(selection, status) => setBulkStatusModal({ ...selection, status })}
          onBulkArchive={(selection) => setBulkArchiveModal({ ...selection, archived: !roleModal.archived })}
          onClose={closeRoleModal}
        />
      )}
      <ConfirmModal
        isOpen={statusModal.open}
        title={statusAction}
        message={resendCredentials
          ? `Email a new temporary password to "${statusModal.name}"? Their old temporary password will stop working.`
          : resendEmail
            ? `Resend the approval email to "${statusModal.name}"? Any previous password setup link may be replaced.`
            : activate
              ? statusModal.staff
                ? `Enable access for "${statusModal.name}"? If they still need to set a password, send the sign-in email from Upload Users.`
                : `Activate "${statusModal.name}" and send an approval email? The account holder may need to complete setup.`
              : `Deactivate "${statusModal.name}"? They will be signed out and blocked from signing in.`}
        confirmLabel={statusAction}
        loadingLabel={statusModal.next === 'disapproved' ? 'Deactivating...' : statusModal.staff ? 'Activating...' : 'Sending email...'}
        isDestructive={statusModal.next === 'disapproved'}
        onConfirm={confirmStatusChange}
        onClose={() => setStatusModal({ open: false, id: null, name: '', next: '' })}
      />
      {profile ? (
        <UserProfileModal
          user={profile}
          readOnly={profile.id === currentUserId}
          revision={revision}
          covered={confirmationOpen}
          onClose={() => setProfile(null)}
          onAction={confirmAccountAction}
        />
      ) : null}
      {bulkStatusModal && (
        <ConfirmModal
          isOpen
          title={bulkStatusModal.status === 'approved' ? 'Activate Accounts' : 'Deactivate Accounts'}
          message={`${bulkStatusModal.status === 'approved' ? 'Activate' : 'Deactivate'} ${bulkStatusModal.accounts.length} selected accounts?${selectionNote(bulkStatusModal)}`}
          confirmLabel={bulkStatusModal.status === 'approved' ? 'Activate Selected' : 'Deactivate Selected'}
          loadingLabel={bulkProgress ? `Processed ${bulkProgress.done} of ${bulkProgress.total}...` : undefined}
          isDestructive={bulkStatusModal.status !== 'approved'}
          onConfirm={() => runBulk(bulkStatusModal, bulkStatusModal.status)}
          onClose={() => setBulkStatusModal(null)}
        />
      )}
      {bulkArchiveModal && (
        <ConfirmModal
          isOpen
          title={bulkRemoving ? 'Remove accounts' : 'Restore accounts'}
          message={`${bulkRemoving ? 'Move to the archive' : 'Restore as inactive'} ${bulkArchiveModal.accounts.length} selected accounts?${selectionNote(bulkArchiveModal)}`}
          confirmLabel={bulkRemoving ? 'Remove selected' : 'Restore selected'}
          loadingLabel={bulkProgress ? `Processed ${bulkProgress.done} of ${bulkProgress.total}...` : undefined}
          isDestructive={bulkRemoving}
          onConfirm={() => runBulk(bulkArchiveModal, bulkRemoving ? 'archive' : 'restore')}
          onClose={() => setBulkArchiveModal(null)}
        />
      )}
    </div>
  );
}

function selectionNote({ offPage, offFilter }) {
  const parts = [];
  if (offFilter) parts.push(`${offFilter} selected outside the current filters.`);
  if (offPage) parts.push(`${offPage} selected on other pages.`);
  return parts.length ? ` ${parts.join(' ')}` : '';
}

function RoleUsersModal({
  role, currentUserId, selected, setSelected, revision, actions, busy, covered, bulkProgress, bulkResult,
  onBulkStatus, onBulkArchive, onClose,
}) {
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState(role.key);
  const [statusGroup, setStatusGroup] = useState(role.initialStatus);
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const searchTerm = search.trim();
  const archive = role.archived ? 'true' : '';
  const statusFilter = statusGroup === 'all' ? '' : statusGroup;
  const selectionSearch = searchTerm.toLowerCase();
  const filterKey = JSON.stringify([searchTerm, roleFilter, statusGroup]);
  const requestKey = JSON.stringify([filterKey, page, revision, attempt]);
  const current = result?.key === requestKey ? result : null;
  const loading = !current;
  const bulkActionsDisabled = busy || loading || Boolean(current?.error);
  const users = current?.data?.users || [];
  const total = current?.data?.pagination.total;
  const visibleIds = new Set(users.map(({ id }) => id));
  const selectableUsers = users.filter(({ id }) => id !== currentUserId);
  const allVisibleSelected = selectableUsers.length > 0 && selectableUsers.every(({ id }) => selected.has(id));
  const someVisibleSelected = selectableUsers.some(({ id }) => selected.has(id));
  const selection = { accounts: [], offPage: 0, offFilter: 0 };

  for (const [id, account] of selected) {
    selection.accounts.push([id, fullName(account)]);
    if (visibleIds.has(id)) continue;
    const matchesStatus = statusGroup === 'all' || STATUS_GROUPS[account.status] === statusGroup;
    const matchesSearch = !searchTerm || [fullName(account), account.email, account.identifier].some(
      (value) => value?.toLowerCase().includes(selectionSearch),
    );
    const matchesRole = !roleFilter || roleFilter === account.role;
    if (matchesStatus && matchesSearch && matchesRole) selection.offPage += 1;
    else selection.offFilter += 1;
  }

  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const data = await getAllUsers({
          role: roleFilter, page, limit: PAGE_SIZE, search: searchTerm,
          statusGroup: statusFilter, archive,
        });
        if (!current) return;
        const lastPage = Math.max(1, Math.ceil(data.pagination.total / PAGE_SIZE));
        if (page > lastPage) {
          setPage(lastPage);
          return;
        }
        setResult({ key: requestKey, data });
      } catch {
        if (current) setResult({ key: requestKey, error: 'Could not load accounts.' });
      }
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [roleFilter, page, searchTerm, statusFilter, archive, requestKey]);

  function changeSearch(value) {
    setSearch(value);
    setPage(1);
  }

  function changeStatus(value) {
    setStatusGroup(value);
    setPage(1);
  }

  function toggleRows(rows, remove) {
    setSelected((previous) => {
      const next = new Map(previous);
      for (const row of rows) {
        if (remove) next.delete(row.id);
        else next.set(row.id, row);
      }
      return next;
    });
  }

  const Icon = role.icon;

  return (
    <div
      className={styles.modalOverlay}
      role="dialog"
      aria-modal="true"
      aria-labelledby="role-modal-title"
      inert={covered}
      onMouseDown={(e) => {
        if (!busy && e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`${styles.modal} ${styles.modalWide}`}>
        <div className={styles.modalHeader}>
          <div className={styles.roleModalTitle}>
            <span
              className={styles.roleModalIcon}
              style={{ '--role-accent': role.color }}
              aria-hidden="true"
            >
              {Icon ? <Icon size={18} strokeWidth={1.9} /> : null}
            </span>
            <div>
              <p className={styles.modalEyebrow}>DIRECTORY</p>
              <h2 id="role-modal-title" className={styles.modalTitle}>{role.label}</h2>
            </div>
          </div>

          <div className={styles.modalHeaderRight}>
            <span className={styles.totalBadge}>{total == null ? '—' : `${total} total`}</span>
            <button
              type="button"
              className={styles.modalClose}
              onClick={onClose}
              disabled={busy}
              aria-label="Close"
            >
              <X size={17} strokeWidth={2} />
            </button>
          </div>
        </div>

        <div className={styles.modalToolbar}>
          <div className={styles.modalSearch}>
            <Search size={16} strokeWidth={2} aria-hidden="true" />
            <input
              type="search"
              value={search}
              disabled={busy}
              onChange={(e) => changeSearch(e.target.value)}
              placeholder="Search by name, email, or ID"
              aria-label="Search accounts"
            />
            {search ? (
              <button
                type="button"
                className={styles.modalSearchClear}
                onClick={() => changeSearch('')}
                disabled={busy}
                aria-label="Clear search"
              >
                <X size={14} strokeWidth={2} />
              </button>
            ) : null}
          </div>

          {!role.key && <select className={styles.roleFilter} aria-label="Filter by role" value={roleFilter}
            disabled={busy} onChange={(event) => { setRoleFilter(event.target.value); setPage(1); }}>
            <option value="">All roles</option>
            {ROLE_FILTERS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
          </select>}
          {!role.archived && <div className={styles.statusFilter} role="group" aria-label="Filter by status">
            {STATUS_FILTERS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`${styles.statusFilterChip} ${
                  statusGroup === option.value ? styles.statusFilterChipActive : ''
                }`}
                onClick={() => changeStatus(option.value)}
                disabled={busy}
                aria-pressed={statusGroup === option.value}
              >
                {option.label}
              </button>
            ))}
          </div>}
          <ExportButton disabled={busy || !total}
            onExport={(format) => exportUserDirectory({ role: roleFilter, search: searchTerm, statusGroup: statusFilter, archive }, format)} />
        </div>

        {/* Bulk bar. Only rendered once something is checked, so the modal keeps
            the same two-row layout when nobody is selecting. */}
        {selected.size > 0 ? (
          <div className={styles.bulkBar} role="group" aria-label="Bulk actions">
            <span className={styles.bulkCount}>
              {selected.size} selected{selectionNote(selection)}
            </span>
            <div className={styles.bulkActions}>
              {!role.archived && <>
              <button
                type="button"
                className={`${styles.bulkButton} ${styles.bulkButtonGood}`}
                onClick={() => onBulkStatus(selection, 'approved')}
                title="Activate every selected account"
                disabled={bulkActionsDisabled}
              >
                <CircleCheck size={15} strokeWidth={2} />
                Activate
              </button>
              <button
                type="button"
                className={`${styles.bulkButton} ${styles.bulkButtonWarn}`}
                onClick={() => onBulkStatus(selection, 'disapproved')}
                title="Deactivate every selected account"
                disabled={bulkActionsDisabled}
              >
                <PowerOff size={15} strokeWidth={2} />
                Deactivate
              </button>
              </>}
              <button
                type="button"
                className={`${styles.bulkButton} ${role.archived ? styles.bulkButtonGood : styles.bulkButtonWarn}`}
                onClick={() => onBulkArchive(selection)}
                disabled={bulkActionsDisabled}
              >
                {role.archived ? <RotateCcw size={15} /> : <Archive size={15} />}
                {role.archived ? 'Restore' : 'Remove'}
              </button>
              <button
                type="button"
                className={styles.bulkButton}
                onClick={() => setSelected(new Map())}
                title="Clear the selection"
                disabled={busy}
              >
                <X size={15} strokeWidth={2} />
                Clear
              </button>
            </div>
          </div>
        ) : null}

        {/* Live progress for a bulk run. Each approved row is one Gmail message,
            so a run of twenty accounts takes a while and an unlabelled wait reads
            as a hang. */}
        {bulkProgress ? (
          <div className={styles.bulkProgress} role="status" aria-live="polite">
            <span className={styles.spinner} aria-hidden="true" />
            Working on {bulkProgress.done} of {bulkProgress.total} - keep this window open.
          </div>
        ) : null}

        <div className={styles.modalBody}>
          {bulkResult && <BulkResults results={bulkResult} />}
          {loading ? (
            <div className={styles.modalLoading}>
              <span className={styles.spinner} aria-hidden="true" />
              Loading {role.label.toLowerCase()}...
            </div>
          ) : current.error ? (
            <div className={styles.modalEmpty} role="alert">
              {current.error}{' '}
              <button type="button" className={styles.bulkButton} onClick={() => setAttempt((value) => value + 1)}>
                Retry
              </button>
            </div>
          ) : users.length === 0 ? (
            <div className={styles.modalEmpty}>No accounts match the current filters.</div>
          ) : (
            <div className={styles.modalTableWrap}>
              <table className={styles.modalTable}>
                <thead>
                  <tr>
                    <th className={styles.checkCell}>
                      <input
                        type="checkbox"
                        className={styles.rowCheck}
                        checked={allVisibleSelected}
                        ref={(checkbox) => {
                          if (checkbox) checkbox.indeterminate = someVisibleSelected && !allVisibleSelected;
                        }}
                        onChange={() => toggleRows(selectableUsers, allVisibleSelected)}
                        disabled={busy || !selectableUsers.length}
                        aria-label={`Select all visible ${role.label.toLowerCase()}`}
                      />
                    </th>
                    <th>User</th>
                    <th>Account ID</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>{role.archived ? 'Date removed' : 'Joined'}</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {users.map((row) => (
                    <tr key={row.id} className={selected.has(row.id) ? styles.rowSelected : undefined}>
                      <td className={styles.checkCell}>
                        <input
                          type="checkbox"
                          className={styles.rowCheck}
                          checked={selected.has(row.id)}
                          onChange={() => toggleRows([row], selected.has(row.id))}
                          disabled={busy || row.id === currentUserId}
                          aria-label={`Select ${`${row.first_name || ''} ${row.last_name || ''}`.trim() || row.email}`}
                        />
                      </td>
                      <td>
                        <div className={styles.userCell}>
                          <div className={styles.avatar}>
                            {`${row.first_name || ''} ${row.last_name || ''}`.trim().charAt(0).toUpperCase() || row.email.charAt(0).toUpperCase()}
                          </div>
                          <div className={styles.userInfo}>
                            <span className={styles.userName}>
                              {fullName(row)}{row.id === currentUserId && ' (you)'}
                            </span>
                            <span className={styles.userEmail}>{row.email}</span>
                          </div>
                        </div>
                      </td>
                      <td>{row.identifier || '—'}</td>
                      <td><span className={styles.roleBadge}>{row.role === 'admin' ? 'Administrator' : row.role}</span></td>
                      <td><StatusBadge status={row.admin_archived_at ? 'archived' : row.status} /></td>
                      <td className={styles.modalTableDate}>
                        <FormatDate value={row.admin_archived_at || row.created_at} />
                      </td>
                      <td><div className={styles.modalTableActions}>{actions(row)}</div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {total > 0 && (
          <footer className={styles.modalScrollHint}>
            Showing {(page - 1) * PAGE_SIZE + 1}–{(page - 1) * PAGE_SIZE + users.length} of {total}
            <Pagination current={page} total={total} limit={PAGE_SIZE} onPageChange={(next) => { if (!busy) setPage(next); }} />
          </footer>
        )}
      </div>
    </div>
  );
}

function BulkResults({ results }) {
  const failed = results.filter((result) => result.error).length;
  const emailFailed = results.filter((result) => result.emailError).length;
  const awaiting = results.filter((result) => result.awaitingActivation).length;

  return (
    <details className={styles.modalScrollHint}>
      <summary>
        {results.length - failed} processed, {failed} failed, {emailFailed} email failures
        {awaiting > 0 && `, ${awaiting} awaiting activation`}
      </summary>
      <ul>
        {results.map(({ id, name, status, error, emailError }) => (
          <li key={id}>{name} — {error || status}{emailError && `. Email failed. ${emailError}`}</li>
        ))}
      </ul>
    </details>
  );
}

// Renders a date as e.g. "12 Mar 2026" with the relative age underneath, so
// joining dates stay readable in the narrow table column.
function FormatDate({ value }) {
  if (!value) return <span className={styles.dateDash}>—</span>;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return <span className={styles.dateDash}>—</span>;

  const day = date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const days = Math.floor((Date.now() - date.getTime()) / 86400000);
  const relative = days < 1 ? 'Today' : days < 30 ? `${days} day${days === 1 ? '' : 's'} ago` : null;

  return (
    <span className={styles.dateCell}>
      <span className={styles.datePrimary}>{day}</span>
      {relative ? <span className={styles.dateRelative}>{relative}</span> : null}
    </span>
  );
}

function StatCard({ icon: Icon, label, value, tone, onClick }) {
  return (
    <button type="button" className={`${styles.statCard} ${styles[`tone${tone}`]}`} onClick={onClick} aria-haspopup="dialog">
      <span className={styles.statIcon} aria-hidden="true">
        <Icon size={17} strokeWidth={1.9} />
      </span>
      <span className={styles.statCopy}>
        <span className={styles.statLabel}>{label}</span>
        <strong className={styles.statValue}>{value}</strong>
      </span>
    </button>
  );
}

function StatusBadge({ status }) {
  const statusClass = {
    approved: styles.statusActive,
    active: styles.statusActive,
    pending: styles.statusPending,
    pending_activation: styles.statusPending,
    disapproved: styles.statusInactive,
    archived: styles.statusInactive,
  }[status] || styles.statusPending;

  const label = {
    approved: 'Active',
    active: 'Active',
    pending: 'Waiting for approval',
    pending_activation: 'Needs to set password',
    disapproved: 'Inactive',
    archived: 'Archived',
  }[status] || status;

  return <span className={`${styles.statusBadge} ${statusClass}`}>{label}</span>;
}
