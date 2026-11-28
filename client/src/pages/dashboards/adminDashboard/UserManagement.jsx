// User management.
// Design system: Lexend + the RequirementsReview maroon palette.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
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
  Trash2,
  UserCog,
  Users,
  Upload,
  X,
} from 'lucide-react';
import {
  getAllUsers,
  getUserDirectorySummary,
  resendApprovalEmail,
  deleteUser,
  updateUserStatus,
} from '../../../api/adminApi';
import Pagination from '../../../components/admin/Pagination';
import ConfirmModal from '../../../components/admin/ConfirmModal';
import UserProfileModal from '../../../components/admin/UserProfileModal';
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

const ROLE_SHORTCUTS = [
  { key: 'supervisor', label: 'Supervisors', icon: Briefcase, color: '#b45309' },
  { key: 'coordinator', label: 'Coordinators', icon: UserCog, color: '#be8c3f' },
  { key: 'student', label: 'Students', icon: GraduationCap, color: '#8b1e2d' },
  { key: 'teacher', label: 'Teachers', icon: School, color: '#37568c' },
];

export default function UserManagement() {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [summary, setSummary] = useState(null);
  const [summaryError, setSummaryError] = useState('');
  const [revision, setRevision] = useState(0);
  const [deleteModal, setDeleteModal] = useState({ open: false, id: null, name: '' });
  const [statusModal, setStatusModal] = useState({ open: false, id: null, name: '', next: '' });
  // Bulk confirmations carry the whole selected id list instead of one id.
  const [bulkStatusModal, setBulkStatusModal] = useState(null);
  const [bulkDeleteModal, setBulkDeleteModal] = useState(null);
  const [profile, setProfile] = useState(null);
  // Which row action is in flight, as { kind, id }. Activation has to wait on a
  // real Gmail round trip and deletion on its cascade, so the affected buttons
  // spin and stay disabled instead of letting the admin click through a second
  // identical request.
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

  function openRoleModal(role) {
    setSelected(new Map());
    setBulkResult(null);
    setRoleModal(role);
  }

  const handleStatusChange = async (id, status) => {
    setBusyAction({ kind: 'status', id });
    try {
      const data = status === 'resend' ? await resendApprovalEmail(id, true) : await updateUserStatus(id, status);
      const emailFailed = data.emailSent === false;
      showToast(data.message, emailFailed ? 'error' : 'success', emailFailed ? 8000 : undefined);
      refreshUser(data.user);
    } catch (err) {
      showToast(err.message, 'error');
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

  const handleDelete = async () => {
    const { id } = deleteModal;
    setBusyAction({ kind: 'delete', id });
    try {
      await deleteUser(id);
      clearProcessedAccounts([id]);
      showToast('User deleted.', 'success');
      setDeleteModal({ open: false, id: null, name: '' });
      refreshDirectory();
    } catch (err) {
      showToast(err.message, 'error');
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
        const result = status === 'delete' ? await deleteUser(id) : await updateUserStatus(id, status);
        results.push({
          id, name,
          status: status === 'delete' ? 'Deleted'
            : result.user?.status === 'pending_activation' ? 'Awaiting activation'
            : status === 'approved' ? 'Active' : 'Inactive',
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
  const totalUsers = summary?.total;
  const closeRoleModal = () => {
    if (!hasBulkWork) setRoleModal(null);
  };

  const actions = (row) => {
    const awaitingActivation = row.role === 'student' && row.status === 'pending_activation';
    const canDeactivate = STATUS_GROUPS[row.status] === 'active' || row.status === 'pending_activation';
    const nextStatus = canDeactivate ? 'disapproved' : 'approved';
    // While this row's action is in flight its own button spins; while any row
    // is busy every other row is disabled so a second mail cannot be queued by
    // accident.
    const statusBusy = busyAction?.kind === 'status' && busyAction.id === row.id;
    const resending = statusBusy && statusModal.next === 'resend';
    const deleteBusy = busyAction?.kind === 'delete' && busyAction.id === row.id;
    const controlsBusy = Boolean(busyAction) || hasBulkWork;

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

        <button
          type="button"
          className={canDeactivate ? styles.rowActionWarn : styles.rowActionGood}
          onClick={() => setStatusModal({ open: true, id: row.id, name: fullName(row), next: nextStatus })}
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
        </button>

        {awaitingActivation && (
          <button
            type="button"
            className={`${styles.rowAction} ${styles.rowActionGood}`}
            onClick={() => setStatusModal({ open: true, id: row.id, name: fullName(row), next: 'resend' })}
            title="Resend credentials"
            aria-label={`Resend credentials for ${fullName(row)}`}
            disabled={controlsBusy}
            aria-busy={resending}
          >
            {resending ? <span className={styles.rowSpinner} aria-hidden="true" /> : <Send size={16} strokeWidth={1.9} />}
          </button>
        )}

        <button
          type="button"
          className={`${styles.rowAction} ${styles.rowActionDanger}`}
          onClick={() => setDeleteModal({ open: true, id: row.id, name: fullName(row) })}
          title="Delete account"
          aria-label={`Delete account for ${fullName(row)}`}
          disabled={controlsBusy}
          aria-busy={deleteBusy}
        >
          {deleteBusy ? (
            <span className={styles.rowSpinner} aria-hidden="true" />
          ) : (
            <Trash2 size={16} strokeWidth={1.9} />
          )}
        </button>
      </div>
    );
  };

  const statCards = [
    { id: 'total', icon: Users, label: 'Total Users', value: totalUsers, tone: 'maroon' },
    { id: 'active', icon: CircleCheck, label: 'Active', value: summary?.active, tone: 'green' },
    { id: 'pending', icon: Clock3, label: 'Pending', value: summary?.pending, tone: 'amber' },
    { id: 'inactive', icon: Ban, label: 'Inactive', value: summary?.inactive, tone: 'blue' },
  ];

  const resendCredentials = statusModal.next === 'resend';
  const activate = statusModal.next === 'approved';
  const statusAction = resendCredentials ? 'Resend credentials' : activate ? 'Activate account' : 'Deactivate account';

  return (
    <div className={styles.page}>
      <section className={styles.pageHeader}>
        <div className={styles.headerCopy}>
          <h1>User Management</h1>
          <p className={styles.headerText}>
            Browse every account registered in the Work Immersion System by role.
            Activate or deactivate accounts at any time.
          </p>
        </div>
        <button
          type="button"
          className={styles.uploadUsersBtn}
          onClick={() => navigate('/dashboard/admin/upload-users')}
          aria-label="Upload users in bulk"
        >
          <Upload size={17} strokeWidth={1.9} aria-hidden="true" />
          Upload Users
        </button>
      </section>

      <section className={styles.statsGrid} aria-label="Account summary">
        {statCards.map((card) => (
          <StatCard
            key={card.id}
            icon={card.icon}
            label={card.label}
            value={card.value ?? '—'}
            tone={card.tone}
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
          <span className={styles.totalBadge}>{totalUsers == null ? '—' : `${totalUsers} total`}</span>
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
        isOpen={deleteModal.open}
        title="Delete User"
        message={`Are you sure you want to delete "${deleteModal.name}"? This action cannot be undone.`}
        confirmLabel="Delete"
        loadingLabel="Deleting..."
        isDestructive
        onConfirm={handleDelete}
        onClose={() => setDeleteModal({ open: false, id: null, name: '' })}
      />
      {roleModal && (
        <RoleUsersModal
          role={roleModal}
          selected={selected}
          setSelected={setSelected}
          revision={revision}
          actions={actions}
          busy={Boolean(busyAction) || hasBulkWork}
          bulkProgress={bulkProgress}
          bulkResult={bulkResult}
          onBulkStatus={(selection, status) => setBulkStatusModal({ ...selection, status })}
          onBulkDelete={setBulkDeleteModal}
          onClose={closeRoleModal}
        />
      )}
      <ConfirmModal
        isOpen={statusModal.open}
        title={statusAction}
        message={resendCredentials
          ? `Send new temporary credentials to "${statusModal.name}"? This replaces the previous temporary password.`
          : activate
            ? `Activate "${statusModal.name}" and send an approval email? Some students will still need to complete activation.`
            : `Deactivate "${statusModal.name}"? The user will no longer be able to sign in.`}
        confirmLabel={statusAction}
        loadingLabel={resendCredentials || activate ? 'Sending email...' : 'Deactivating...'}
        isDestructive={!resendCredentials && !activate}
        onConfirm={confirmStatusChange}
        onClose={() => setStatusModal({ open: false, id: null, name: '', next: '' })}
      />
      {profile ? (
        <UserProfileModal user={profile} onClose={() => setProfile(null)} onUpdated={refreshUser} />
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
      {bulkDeleteModal && (
        <ConfirmModal
          isOpen
          title="Delete Accounts"
          message={`Permanently delete ${bulkDeleteModal.accounts.length} selected accounts?${selectionNote(bulkDeleteModal)}`}
          confirmLabel="Delete Selected"
          loadingLabel={bulkProgress ? `Processed ${bulkProgress.done} of ${bulkProgress.total}...` : undefined}
          isDestructive
          onConfirm={() => runBulk(bulkDeleteModal, 'delete')}
          onClose={() => setBulkDeleteModal(null)}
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
  role, selected, setSelected, revision, actions, busy, bulkProgress, bulkResult,
  onBulkStatus, onBulkDelete, onClose,
}) {
  const [search, setSearch] = useState('');
  const [statusGroup, setStatusGroup] = useState('all');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const searchTerm = search.trim();
  const selectionSearch = searchTerm.toLowerCase();
  const filterKey = JSON.stringify([searchTerm, statusGroup]);
  const requestKey = JSON.stringify([filterKey, page, revision, attempt]);
  const current = result?.key === requestKey ? result : null;
  const loading = !current;
  const bulkActionsDisabled = busy || loading || Boolean(current?.error);
  const users = current?.data?.users || [];
  const total = current?.data?.pagination.total;
  const visibleIds = new Set(users.map(({ id }) => id));
  const allVisibleSelected = users.length > 0 && users.every(({ id }) => selected.has(id));
  const selection = { accounts: [], offPage: 0, offFilter: 0 };

  for (const [id, account] of selected) {
    selection.accounts.push([id, fullName(account)]);
    if (visibleIds.has(id)) continue;
    const matchesStatus = statusGroup === 'all' || STATUS_GROUPS[account.status] === statusGroup;
    const matchesSearch = !searchTerm || [fullName(account), account.email, account.identifier].some(
      (value) => value?.toLowerCase().includes(selectionSearch),
    );
    if (matchesStatus && matchesSearch) selection.offPage += 1;
    else selection.offFilter += 1;
  }

  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const data = await getAllUsers({
          role: role.key, page, limit: PAGE_SIZE, search: searchTerm,
          statusGroup: statusGroup === 'all' ? '' : statusGroup,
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
  }, [role.key, page, searchTerm, statusGroup, requestKey]);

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
              placeholder={`Search ${role.label.toLowerCase()} by name, email or ID`}
              aria-label={`Search ${role.label}`}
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

          <div className={styles.statusFilter} role="group" aria-label="Filter by status">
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
          </div>
        </div>

        {/* Bulk bar. Only rendered once something is checked, so the modal keeps
            the same two-row layout when nobody is selecting. */}
        {selected.size > 0 ? (
          <div className={styles.bulkBar} role="group" aria-label="Bulk actions">
            <span className={styles.bulkCount}>
              {selected.size} selected{selectionNote(selection)}
            </span>
            <div className={styles.bulkActions}>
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
              <button
                type="button"
                className={`${styles.bulkButton} ${styles.bulkButtonDanger}`}
                onClick={() => onBulkDelete(selection)}
                title="Delete every selected account"
                disabled={bulkActionsDisabled}
              >
                <Trash2 size={15} strokeWidth={2} />
                Delete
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
            <div className={styles.modalEmpty}>No {role.label.toLowerCase()} match the current filters.</div>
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
                        onChange={() => toggleRows(users, allVisibleSelected)}
                        disabled={busy}
                        aria-label={`Select all visible ${role.label.toLowerCase()}`}
                      />
                    </th>
                    <th>User</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Joined</th>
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
                          disabled={busy}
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
                              {`${row.first_name || ''} ${row.last_name || ''}`.trim() || row.email}
                            </span>
                            <span className={styles.userEmail}>{row.email}</span>
                          </div>
                        </div>
                      </td>
                      <td><span className={styles.roleBadge}>{row.role}</span></td>
                      <td><StatusBadge status={row.status} /></td>
                      <td className={styles.modalTableDate}>
                        <FormatDate value={row.created_at} />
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
  const awaiting = results.filter((result) => result.status === 'Awaiting activation').length;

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

function StatCard({ icon: Icon, label, value, tone }) {  return (
    <div className={`${styles.statCard} ${styles[`tone${tone}`]}`}>
      <span className={styles.statIcon} aria-hidden="true">
        <Icon size={17} strokeWidth={1.9} />
      </span>
      <span className={styles.statCopy}>
        <span className={styles.statLabel}>{label}</span>
        <strong className={styles.statValue}>{value}</strong>
      </span>
    </div>
  );
}

function StatusBadge({ status }) {
  const statusClass = {
    approved: styles.statusActive,
    active: styles.statusActive,
    pending: styles.statusPending,
    pending_activation: styles.statusPending,
    disapproved: styles.statusInactive,
  }[status] || styles.statusPending;

  const label = {
    approved: 'Active',
    active: 'Active',
    pending: 'Pending',
    pending_activation: 'Pending Activation',
    disapproved: 'Inactive',
  }[status] || status;

  return <span className={`${styles.statusBadge} ${statusClass}`}>{label}</span>;
}
