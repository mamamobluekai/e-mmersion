import { useEffect, useState } from 'react';
import { getAdminProfileChangeRequests, reviewAdminProfileChange } from '../../../api/adminApi';
import { DeploymentDialog } from '../PartnerDeployments';
import { displayProfileValue, profileFields } from '../../../utils/profileChangeFields';
import styles from '../PartnerDeployments.module.css';

const statuses = { pending: 'Pending', approved: 'Approved', denied: 'Denied' };
const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' });

function RequestReview({ request, onClose, onSave }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await reviewAdminProfileChange(request.id, {
        decision: data.get('decision'), note: data.get('note'), emailConfirmed: data.has('emailConfirmed'),
      });
      onSave();
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  }

  return <DeploymentDialog title={`Review ${profileFields[request.field].toLowerCase()} request`} busy={busy} onClose={onClose}>
    <p>{request.account_email} · {request.role}</p>
    <dl>
      <div><dt>Current at submission</dt><dd>{displayProfileValue(request.field, request.current_value)}</dd></div>
      <div><dt>Requested</dt><dd>{displayProfileValue(request.field, request.requested_value)}</dd></div>
      <div><dt>Reason</dt><dd>{request.reason}</dd></div>
      <div><dt>Status</dt><dd>{statuses[request.status]}</dd></div>
    </dl>
    {request.review_note && <p>{request.review_note}</p>}
    {request.status === 'pending' && <form className={styles.form} onSubmit={submit}>
      <label>Decision
        <select name="decision" defaultValue="" required disabled={busy}>
          <option value="" disabled>Choose a decision</option>
          <option value="approved">Approve and apply change</option>
          <option value="denied">Deny request</option>
        </select>
      </label>
      <label>Review note (required for denial)<textarea name="note" maxLength={1000} disabled={busy} /></label>
      {request.field === 'email' && <label>
        <input type="checkbox" name="emailConfirmed" disabled={busy} />
        I verified that the requester controls the new email address.
      </label>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <div className={styles.actions}><button className={styles.primary} disabled={busy}>{busy ? 'Saving…' : 'Save decision'}</button></div>
    </form>}
  </DeploymentDialog>;
}

export default function ProfileChangeInbox() {
  const [status, setStatus] = useState('pending');
  const [before, setBefore] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const request = new AbortController();
    getAdminProfileChangeRequests(status, before, request.signal)
      .then((data) => { if (!request.signal.aborted) setResult({ data }); })
      .catch((err) => { if (!request.signal.aborted) setResult({ error: err.message }); });
    return () => request.abort();
  }, [status, before, attempt]);

  function refresh() {
    setResult(null);
    setAttempt((value) => value + 1);
  }

  return <section className={styles.page}>
    <header className={styles.header}>
      <div><h1>Profile Change Requests</h1><p>Review requests to update a name, sign-in email, or phone number.</p></div>
    </header>
    <div className={`${styles.panel} ${styles.form}`}>
      <label>Request status<select value={status} onChange={(event) => {
        setResult(null); setBefore(null); setStatus(event.target.value); setMessage('');
      }}>
        {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      {message && <p role="status" className={styles.notice}>{message}</p>}
      {!result ? <p role="status">Loading requests…</p>
        : result.error ? <div role="alert" className={styles.error}>{result.error}{' '}
          <button type="button" className={styles.secondary} onClick={refresh}>Retry</button></div>
          : result.data.requests.length === 0 ? <p>No {statuses[status].toLowerCase()} requests.</p> :
            <ul className={styles.roster}>
              {result.data.requests.map((request) => <li key={request.id}>
                <div><strong>{profileFields[request.field]}</strong><p>{request.account_email} · {request.role} · {dateFormat.format(new Date(request.created_at))}</p></div>
                <button type="button" className={styles.secondary} onClick={() => setSelected(request)}>{status === 'pending' ? 'Review' : 'View'}</button>
              </li>)}
            </ul>}
      {result?.data?.next && <button type="button" className={styles.secondary} onClick={() => { setBefore(result.data.next); setResult(null); }}>Older requests</button>}
      {before && <button type="button" className={styles.secondary} onClick={() => { setBefore(null); setResult(null); }}>Newest requests</button>}
    </div>
    {selected && <RequestReview request={selected} onClose={() => setSelected(null)} onSave={() => {
      setSelected(null);
      setMessage('Decision saved.');
      refresh();
    }} />}
  </section>;
}
