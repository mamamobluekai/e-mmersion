import { useEffect, useState } from 'react';
import { getProfileChangeRequests, requestProfileChange } from '../../api/userApi';
import { displayProfileValue, profileFields } from '../../utils/profileChangeFields';
import { DeploymentDialog } from './PartnerDeployments';
import styles from './PartnerDeployments.module.css';

export default function ProfileChangeRequest({ onClose, onProfileLoaded }) {
  const [data, setData] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [field, setField] = useState('phone');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    const request = new AbortController();
    getProfileChangeRequests(request.signal).then((profile) => {
      if (!request.signal.aborted) setData(profile);
    }).catch((err) => {
      if (!request.signal.aborted) setError(err.message);
    });
    return () => request.abort();
  }, [attempt]);

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const value = field === 'name'
      ? { first_name: values.get('first_name'), last_name: values.get('last_name') }
      : values.get('value');
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { request } = await requestProfileChange({ field, value, reason: values.get('reason') });
      setData((current) => ({ ...current, submittedToday: true, requests: [request, ...current.requests] }));
      setMessage('Sent to the administrator for review.');
      form.reset();
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  }

  const pending = data?.requests.some((request) => request.field === field && request.status === 'pending');
  return <DeploymentDialog title="Request a profile change" busy={busy} onClose={() => {
    if (data) onProfileLoaded?.();
    onClose();
  }}>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {!data && (error ? <button type="button" className={styles.secondary} onClick={() => { setError(''); setAttempt((value) => value + 1); }}>Retry</button>
      : <p role="status">Loading your profile…</p>)}
    {data && <>
      <div className={styles.form}>
        <label>Information to change
          <select value={field} onChange={(event) => { setField(event.target.value); setError(''); setMessage(''); }} disabled={busy}>
            {Object.entries(profileFields).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <p><strong>Current {profileFields[field].toLowerCase()}</strong> {displayProfileValue(field, data.current[field])}</p>
      </div>
      {message && <p role="status" className={styles.notice}>{message}</p>}
      {data.submittedToday ? <p>You’ve used today’s profile change request. You can send another after midnight Philippine time.</p> :
        pending ? <p>A request for this information is already awaiting review.</p> :
        <form key={field} className={styles.form} onSubmit={submit}>
          {field === 'name' ? <div className={styles.formGrid}>
            <label>New first name<input name="first_name" maxLength={100} required disabled={busy} /></label>
            <label>New last name<input name="last_name" maxLength={100} required disabled={busy} /></label>
          </div> : <label>New {profileFields[field].toLowerCase()}
            <input name="value" type={field === 'phone' ? 'tel' : 'email'} required maxLength={field === 'phone' ? 50 : 255} disabled={busy} />
          </label>}
          <label>Reason for the change<textarea name="reason" maxLength={1000} required disabled={busy} /></label>
          {field === 'email' && <p>After approval, sign in using the new email address.</p>}
          <div className={styles.actions}><button className={styles.primary} disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button></div>
        </form>}
      {data.requests.length > 0 && <section>
        <h3>Recent requests</h3>
        <ul className={styles.roster}>
          {data.requests.map((request) => <li key={request.id}>
            <strong>{profileFields[request.field]} · {request.status}</strong>
            <span>{displayProfileValue(request.field, request.requested_value)}</span>
            {request.review_note && <p>{request.review_note}</p>}
          </li>)}
        </ul>
      </section>}
    </>}
  </DeploymentDialog>;
}
