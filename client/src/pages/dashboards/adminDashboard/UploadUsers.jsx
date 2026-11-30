import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Plus, Upload, ArrowRight, Mail } from 'lucide-react';
import { getStaffUploadAccounts, resendStaffCredentials } from '../../../api/adminApi';
import ConfirmModal from '../../../components/admin/ConfirmModal';
import Pagination from '../../../components/admin/Pagination';
import { useToast } from '../../../components/admin/toastContext';
import styles from './UploadUsers.module.css';

export default function UploadUsers() {
  const navigate = useNavigate();
  const { key, state } = useLocation();
  const [hovered, setHovered] = useState(null);

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h1>Upload Users</h1>
          <p>
            Add teachers and coordinators manually or import them from Excel.
            Each new user receives a temporary password by email and completes setup at first sign-in.
          </p>
        </div>
      </div>

      <div className={styles.actionGrid}>
        <button
          type="button"
          className={`${styles.actionCard} ${hovered === 'manual' ? styles.actionCardHovered : ''}`}
          onMouseEnter={() => setHovered('manual')}
          onMouseLeave={() => setHovered(null)}
          onClick={() => navigate('/dashboard/admin/manual-users')}
          aria-label="Add user manually"
        >
          <div className={styles.actionIcon}>
            <Plus size={20} aria-hidden="true" />
          </div>
          <div>
            <h3>Add User Manually</h3>
            <p>
              Create a teacher or coordinator account one at a time
              by entering their details.
            </p>
          </div>
          <span className={styles.actionArrow}>
            <ArrowRight size={16} aria-hidden="true" />
          </span>
        </button>

        <button
          type="button"
          className={`${styles.actionCard} ${hovered === 'bulk' ? styles.actionCardHovered : ''}`}
          onMouseEnter={() => setHovered('bulk')}
          onMouseLeave={() => setHovered(null)}
          onClick={() => navigate('/dashboard/admin/upload-bulk')}
          aria-label="Upload users from Excel"
        >
          <div className={styles.actionIcon}>
            <Upload size={20} aria-hidden="true" />
          </div>
          <div>
            <h3>Upload Users from Excel</h3>
            <p>
              Import teachers and coordinators in bulk from an
              Excel workbook.
            </p>
          </div>
          <span className={styles.actionArrow}>
            <ArrowRight size={16} aria-hidden="true" />
          </span>
        </button>
      </div>
      <StaffAccounts key={key} initialSearch={state?.resendEmail} initialError={state?.emailError} />
    </div>
  );
}

const PAGE_SIZE = 20;
const STATUS_LABELS = { pending: 'Waiting for approval', pending_activation: 'Needs to set password' };
const resendLabel = (account) => account?.status === 'pending_activation' ? 'Resend sign-in email' : 'Resend password link';

function StaffAccounts({ initialSearch = '', initialError }) {
  const { showToast } = useToast();
  const [search, setSearch] = useState(initialSearch);
  const [role, setRole] = useState('');
  const [statusGroup, setStatusGroup] = useState('');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState(null);
  const [recipient, setRecipient] = useState(null);
  const [deliveryError, setDeliveryError] = useState(initialError);
  const term = search.trim();
  const query = useMemo(() => ({ search: term, role, statusGroup, page, limit: PAGE_SIZE }), [term, role, statusGroup, page]);
  const current = result?.query === query && result.revision === revision ? result : null;
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const data = await getStaffUploadAccounts(query);
        if (cancelled) return;
        const lastPage = Math.max(1, Math.ceil(data.pagination.total / PAGE_SIZE));
        if (query.page > lastPage) setPage(lastPage);
        else setResult({ query, revision, ...data });
      } catch (error) {
        if (!cancelled) setResult({ query, revision, error: error.message });
      }
    }, 150);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, revision]);

  async function resend() {
    setDeliveryError(null);
    try {
      const data = await resendStaffCredentials(recipient.id);
      if (data.emailSent) showToast(data.message, 'success');
      else setDeliveryError([data.message, data.emailError].filter(Boolean).join(' '));
    } catch (error) {
      setDeliveryError(error.message);
    } finally {
      refresh();
    }
  }

  return (
    <section className={styles.staffCard} aria-labelledby="staff-accounts-heading">
      <h2 id="staff-accounts-heading">Staff accounts</h2>
      <div className={styles.staffFilters}>
        <label className={styles.staffSearch}>
          Search staff
          <input type="search" placeholder="Name, email, or ID" value={search}
            onChange={(event) => { setSearch(event.target.value); setPage(1); setDeliveryError(null); }} />
        </label>
        <label>
          Role
          <select value={role} onChange={(event) => { setRole(event.target.value); setPage(1); }}>
            <option value="">All roles</option>
            <option value="teacher">Teachers</option>
            <option value="coordinator">Coordinators</option>
          </select>
        </label>
        <label>
          Status
          <select value={statusGroup} onChange={(event) => { setStatusGroup(event.target.value); setPage(1); }}>
            <option value="">Pending and active</option>
            <option value="pending">Pending</option>
            <option value="active">Active</option>
          </select>
        </label>
      </div>
      {deliveryError && <p className={styles.staffError} role="alert">{deliveryError}</p>}
      {!current ? <p role="status">Loading staff accounts…</p>
        : current.error ? (
          <div>
            <p className={styles.staffError} role="alert">{current.error}</p>
            <button type="button" className={styles.backBtn} onClick={refresh}>Retry</button>
          </div>
        ) : current.users.length === 0 ? <p role="status">No staff accounts match your filters.</p> : (
          <>
            <div className={styles.staffTableWrap} tabIndex={0} role="region" aria-labelledby="staff-accounts-heading">
              <table className={styles.staffTable}>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Email</th>
                    <th scope="col">Role</th>
                    <th scope="col">Staff ID</th>
                    <th scope="col">Status</th>
                    <th scope="col">Sign-in email</th>
                  </tr>
                </thead>
                <tbody>
                  {current.users.map((account) => {
                    const name = `${account.first_name} ${account.last_name}`.trim() || account.email;
                    const pending = STATUS_LABELS[account.status];
                    return (
                      <tr key={account.id}>
                        <th scope="row">{name}</th>
                        <td>{account.email}</td>
                        <td>{account.role === 'teacher' ? 'Teacher' : 'Coordinator'}</td>
                        <td>{account.identifier || '—'}</td>
                        <td><span className={pending ? styles.staffPending : styles.staffActive}>{pending || 'Active'}</span></td>
                        <td>{account.needs_password_setup ? (
                          <button type="button" className={styles.backBtn} onClick={() => setRecipient(account)}
                            aria-label={`${resendLabel(account)} for ${name}`}>
                            <Mail size={15} aria-hidden="true" /> {resendLabel(account)}
                          </button>
                        ) : pending ? '—' : 'Password already set'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination current={page} total={current.pagination.total} limit={PAGE_SIZE} onPageChange={setPage} />
          </>
        )}
      <ConfirmModal isOpen={Boolean(recipient)} title={resendLabel(recipient)} confirmLabel={resendLabel(recipient)}
        message={recipient?.status === 'pending_activation'
          ? `Email a new temporary password to ${recipient.email}? Once the email is sent, the old password will stop working.`
          : `Email ${recipient?.email} a new link to set their password?`}
        loadingLabel="Sending email…" onConfirm={resend} onClose={() => setRecipient(null)} />
    </section>
  );
}
