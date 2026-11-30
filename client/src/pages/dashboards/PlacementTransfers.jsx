import { useEffect, useState } from 'react';
import { partnerDeploymentApi } from '../../api/partnerDeploymentApi';
import styles from './PartnerDeployments.module.css';

export default function PlacementTransfers({ role, placement, deploymentId, deploymentIds, institutionId, requestId, onClearFilter, showEmpty = false }) {
  const [allRequests, setRequests] = useState([]);
  const requests = deploymentIds ? allRequests.filter((request) => deploymentIds.has(request.from_deployment_request_id) ||
    deploymentIds.has(request.to_deployment_request_id)) : allRequests;
  const [destinations, setDestinations] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [requestingFor, setRequestingFor] = useState(null);
  const [history, setHistory] = useState(false);
  const [decliningId, setDecliningId] = useState(null);
  const coordinator = role === 'coordinator';
  const student = role === 'student';

  useEffect(() => {
    const reload = () => {
      if (document.visibilityState === 'visible') setRefresh((value) => value + 1);
    };
    const timer = window.setInterval(reload, 30000);
    window.addEventListener('focus', reload);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', reload);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams();
    if (deploymentId) params.set('deployment_id', deploymentId);
    if (institutionId) params.set('institution_id', institutionId);
    Promise.all([
      partnerDeploymentApi(role, params.size ? `/reassignments?${params}` : '/reassignments'),
      role === 'coordinator' ? partnerDeploymentApi(role) : Promise.resolve({ requests: [] }),
    ]).then(([transfers, deployments]) => {
      if (!active) return;
      setRequests(transfers.requests ?? []);
      setDestinations(deployments.requests ?? []);
      setLoaded(true);
      setLoadError('');
    }).catch((err) => { if (active) setLoadError(err.message); });
    return () => { active = false; };
  }, [role, deploymentId, institutionId, refresh]);

  async function save(path, body, method) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await partnerDeploymentApi(role, path, body, method);
      if (coordinator) {
        const feedback = {
          approved: `Transfer finalized. ${result.remaining_hours} hours remain at the receiving placement.`,
          rejected: 'Request declined. The current placement stays active.',
          select_destination: 'Receiving placement sent for confirmation.',
        };
        setMessage(feedback[body.decision]);
        if (['approved', 'rejected'].includes(body.decision)) setHistory(true);
        setDecliningId(null);
      }
      if (student) {
        setRequests((current) => [{
          ...result.request,
          from_deployment_request_id: body.from_deployment_request_id,
          from_partner_name: placement.company_name,
          reason: body.reason,
        }, ...current.filter(({ id }) => id !== result.request.id)]);
        setMessage('Request sent to your coordinator.');
      }
      setRequestingFor(null);
      setRefresh((value) => value + 1);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const pending = requests.some((request) => request.status === 'pending' && request.from_deployment_request_id === placement?.deployment_id);
  const eligible = placement?.can_request_reassignment ?? (placement?.status === 'Ongoing');
  const canRequest = student && loaded && !loadError && eligible && !pending;
  const requesting = placement && requestingFor === placement.deployment_id;
  const pendingCount = requests.filter((request) => request.status === 'pending').length;
  const visible = coordinator ? requests.filter((request) => requestId ? String(request.id) === requestId
    : (request.status !== 'pending') === history) : requests;
  if (!student && !coordinator && !showEmpty && !requests.length && !error && !loadError) return null;
  return <section className={`${styles.panel} ${showEmpty ? styles.transferQueue : ''} ${student ? styles.studentTransfers : ''}`}>
    {student ? <h2>Placement reassignment</h2> : !coordinator && <h3>Placement reassignment</h3>}
    {coordinator && <div className={styles.headingRow}>
      {requestId ? <h2>Transfer request</h2> : <div className={styles.tabs} role="group" aria-label="Request status">
        <button type="button" aria-pressed={!history} onClick={() => setHistory(false)}>Pending ({pendingCount})</button>
        <button type="button" aria-pressed={history} onClick={() => setHistory(true)}>History ({requests.length - pendingCount})</button>
      </div>}
      {(requestId || deploymentId) && <button type="button" className={styles.secondary} onClick={onClearFilter}>View all requests</button>}
    </div>}
    {loadError && <p className={styles.error} role="alert">{loadError}{' '}
      <button className={styles.secondary} type="button" onClick={() => setRefresh((value) => value + 1)}>Retry</button>
    </p>}
    {error && <p className={styles.error} role="alert">{error}</p>}
    {message && <p className={styles.notice} role="status">{message}</p>}
    {(student || coordinator || showEmpty) && !loaded && !loadError && <p role="status">Loading reassignment requests…</p>}
    {showEmpty && loaded && !loadError && !visible.length && <p>No reassignment requests for your deployments yet.</p>}
    {coordinator && loaded && !visible.length && <p>{requestId ? 'This request is unavailable.'
      : history ? 'There are no resolved requests to show.' : 'There are no pending requests to review.'}</p>}
    {student && loaded && !loadError && (
      <p>{pending ? 'Your request for this placement is pending.' : eligible
        ? 'Ask your coordinator to review a change to your assigned workplace.'
        : 'You can request a change during an active placement.'}</p>
    )}
    {canRequest && !requesting && <button type="button" className={styles.primary} disabled={busy}
      onClick={() => { setError(''); setRequestingFor(placement.deployment_id); }}>Request reassignment</button>}
    {canRequest && requesting && <form key={placement.deployment_id} className={styles.form} onSubmit={(event) => {
      event.preventDefault();
      const reason = String(new FormData(event.currentTarget).get('reason') || '').trim();
      if (!reason) {
        setError('Enter a reason for your coordinator.');
        return;
      }
      if (!busy) void save('/reassignments', { from_deployment_request_id: placement.deployment_id, reason }, 'POST');
    }}>
      <label>Reason for the request
        <textarea name="reason" rows={3} maxLength={2000} required aria-describedby="placement-reason-example" />
      </label>
      <small id="placement-reason-example">Example: “I can’t reliably get to my assigned workplace using public transport.”</small>
      <p>Your current placement stays active while the request is reviewed.</p>
      <div className={styles.actions}>
        <button className={styles.primary} disabled={busy}>Submit request</button>
        <button className={styles.secondary} disabled={busy} type="button" onClick={() => { setError(''); setRequestingFor(null); }}>Cancel</button>
      </div>
    </form>}
    {visible.map((request) => {
      const review = (decision, data = {}) => save(role === 'teacher' ? `/reassignments/${request.id}` : `/reassignment/${request.id}`,
        { decision, ...data }, 'PUT');
      const source = destinations.find(({ id }) => id === request.from_deployment_request_id);
      const eligible = destinations.filter((item) => item.teacher_batch_id && ['approved', 'ongoing'].includes(item.status) &&
        item.partner_institution_id !== source?.partner_institution_id && item.immersion_period_id === source?.immersion_period_id);
      const waiting = request.status === 'pending';
      const status = { pending: 'Pending', approved: 'Transferred', rejected: 'Declined', cancelled: 'Cancelled' }[request.status];
      return <article key={request.id} className={coordinator || showEmpty ? `${styles.panel} ${styles.form}` : styles.form}>
        {coordinator && <div className={styles.headingRow}>
          <h3>{request.first_name} {request.last_name}</h3>
          <span className={styles.badge} data-state={request.status}>{status}</span>
        </div>}
        {!coordinator && role !== 'student' && <strong>{request.first_name} {request.last_name}</strong>}
        <p>{request.from_partner_name}{request.to_partner_name && ` → ${request.to_partner_name}`}{!coordinator && ` · ${student ? status || request.status : request.status}`}</p>
        {request.reason && <p>{request.reason}</p>}
        {request.review_notes && <p>{request.review_notes}</p>}
        {request.verified_at && <p>{Number(request.verified_hours_at_source)} hours verified at the source placement.</p>}
        {coordinator && waiting && !request.verified_at && <p>Waiting for the source teacher to verify credited hours.</p>}
        {request.confirmed_at && <p>Receiving supervisor confirmed.</p>}
        {coordinator && waiting && request.to_deployment_request_id && !request.confirmed_at && <p>Waiting for the receiving supervisor to confirm.</p>}
        {request.effective_on && <p>New placement starts {request.effective_on}.</p>}
        {waiting && coordinator && <>
          {eligible.length ? <form className={styles.form} onSubmit={(event) => {
            event.preventDefault();
            review('select_destination', { to_deployment_request_id: new FormData(event.currentTarget).get('destination') });
          }}>
            <label>Receiving placement<select name="destination" required defaultValue="">
              <option value="">Choose a placement</option>
              {eligible.map((item) => <option key={item.id} value={item.id}>{item.partner_name} · {item.reference}</option>)}
            </select></label>
            <button className={styles.secondary} disabled={busy}>Send for confirmation</button>
          </form> : <p>No other deployed partner in this immersion period is available to select.</p>}
          <div className={styles.actions}>
            <button type="button" className={styles.primary} disabled={busy || !request.confirmed_at || !request.verified_at} onClick={() => review('approved')}>Finalize transfer</button>
            {decliningId !== request.id && <button type="button" className={styles.secondary} disabled={busy}
              onClick={() => setDecliningId(request.id)}>Decline request</button>}
          </div>
          {decliningId === request.id && <form className={styles.form} onSubmit={(event) => {
            event.preventDefault();
            review('rejected', { review_notes: new FormData(event.currentTarget).get('notes') });
          }}>
            <label>Note to the student (optional)<textarea name="notes" maxLength={2000} rows={3} /></label>
            <div className={styles.actions}>
              <button className={styles.primary} disabled={busy}>Confirm decline</button>
              <button type="button" className={styles.secondary} disabled={busy} onClick={() => setDecliningId(null)}>Cancel</button>
            </div>
          </form>}
        </>}
        {waiting && role === 'teacher' && <button type="button" className={styles.secondary} disabled={busy} onClick={() => review('verify_hours')}>
          {request.verified_at ? 'Refresh verified hours' : 'Verify credited attendance hours'}
        </button>}
        {waiting && request.receiving_supervisor && <div className={styles.actions}>
          <button type="button" className={styles.primary} disabled={busy || Boolean(request.confirmed_at)} onClick={() => review('confirm_destination')}>Confirm receiving placement</button>
          <button type="button" className={styles.secondary} disabled={busy} onClick={() => review('decline_destination')}>Decline placement</button>
        </div>}
      </article>;
    })}
  </section>;
}
