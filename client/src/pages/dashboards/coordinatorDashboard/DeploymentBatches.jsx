import { useEffect, useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CoordinatorArchiveLink } from './CoordinatorArchive';
import { Building2, ChevronRight } from 'lucide-react';
import { partnerDeploymentApi } from '../../../api/partnerDeploymentApi';
import InstitutionCover from '../../../components/shared/InstitutionCover';
import { DeploymentDialog } from '../PartnerDeployments';
import styles from '../PartnerDeployments.module.css';

const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' });
const yearFormat = new Intl.DateTimeFormat('en-PH', { year: 'numeric', timeZone: 'Asia/Manila' });
const scheduleLabels = {
  upcoming: 'Upcoming',
  ongoing: 'Ongoing',
  completed: 'Completed',
  cancelled: 'Cancelled',
  not_scheduled: 'Not scheduled',
};

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value.length === 10 ? `${value}T00:00:00+08:00` : value);
  return Number.isNaN(date.getTime()) ? '' : dateFormat.format(date);
}

function scheduleDates(schedule) {
  const start = formatDate(schedule?.start);
  const end = formatDate(schedule?.end);
  return start && end ? `${start} – ${end}` : 'Unavailable';
}

function DeploymentBadges({ deployment }) {
  const state = ['cancelled', 'completed'].includes(deployment.status) ? deployment.status : deployment.schedule_status;
  return <div className={styles.badges} role="group" aria-label="Deployment status">
    <span className={styles.badge} data-state={state}>{scheduleLabels[state] || scheduleLabels.not_scheduled}</span>
    {deployment.archived && <span className={styles.badge}>Archived</span>}
  </div>;
}

function DeployedInstitutionCard({ deployment, onOpen }) {
  const headingId = useId();
  const details = [
    ['Assigned Teacher', deployment.teacher_name || 'Unassigned'],
    ['Assigned Supervisor', deployment.supervisor_name || 'Unassigned'],
    ['Roster Total', deployment.student_count],
    ['Ended Placements', deployment.ended_student_count],
    ['Attendance Records', deployment.attendance_count ?? 0],
    ['Deployment Schedule', scheduleDates(deployment.confirmed_schedule)],
  ];

  return <article className={`${styles.partnerCard} ${styles.interactivePartnerCard}`} aria-labelledby={headingId}>
    <header>
      <InstitutionCover url={deployment.cover_photo_url} />
      <div className={styles.partnerCardHeader}>
        <span className={styles.partnerIcon}><Building2 size={21} aria-hidden="true" /></span>
        <h3 id={headingId} className={styles.partnerName}>{deployment.partner_name}</h3>
        <p className={styles.partnerMeta}>{deployment.reference}</p>
        <DeploymentBadges deployment={deployment} />
      </div>
    </header>
    <dl className={styles.partnerDetails}>
      {details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
    <div className={styles.partnerCardFooter}>
      <span className={styles.batchRosterAction} aria-hidden="true">
        View deployed students <ChevronRight size={16} />
      </span>
    </div>
    <button type="button" className={styles.partnerCardTrigger} aria-haspopup="dialog"
      aria-label={`View deployed students at ${deployment.partner_name} · ${deployment.reference}`} onClick={onOpen} />
  </article>;
}

function BatchSection({ batch, onOpen, searching }) {
  const headingId = useId();
  const institutions = batch.deployments.length;
  return <section className={styles.batchGroup} id={`deployment-batch-${batch.id}`} aria-labelledby={headingId}>
    <header className={styles.batchGroupHeader}>
      <h2 id={headingId}>{batch.name}</h2>
      <p>Deployed <time dateTime={batch.created_at}>{formatDate(batch.created_at)}</time> ·{' '}
        {institutions} {searching ? 'matching ' : ''}{institutions === 1 ? 'institution' : 'institutions'}</p>
      {batch.deployments.some(({ archived }) => !archived) && <CoordinatorArchiveLink batches manage batchId={batch.id} />}
    </header>
    <div className={styles.cards}>
      {batch.deployments.map((deployment) => <DeployedInstitutionCard key={deployment.request_id} deployment={deployment}
        onOpen={() => onOpen({ batchId: batch.id, requestId: deployment.request_id })} />)}
    </div>
  </section>;
}

function BatchRosterDialog({ batchId, deployment, revision, onClose }) {
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState({});

  useEffect(() => {
    let active = true;
    partnerDeploymentApi('coordinator', `/batches/${batchId}/roster`).then(
      ({ students_by_request }) => { if (active) setResult({ students: students_by_request[deployment.request_id] || [] }); },
      (error) => { if (active) setResult((previous) => ({ ...previous, error: error.message })); },
    );
    return () => { active = false; };
  }, [batchId, deployment.request_id, revision, retry]);

  return <DeploymentDialog title={`${deployment.partner_name} · ${deployment.reference}`} onClose={onClose}>
    <p>{deployment.teacher_name || 'Unassigned teacher'} · {deployment.supervisor_name || 'Unassigned supervisor'}</p>
    <div className={styles.actions}>
      <DeploymentBadges deployment={deployment} />
      <span>{scheduleDates(deployment.confirmed_schedule)}</span>
    </div>
    {!result.error && !result.students && <p role="status">Loading deployed students…</p>}
    {result.error && <div className={styles.actions}>
      <p className={styles.error} role="alert">{result.students ? `Could not refresh the roster. Showing the last loaded list. ${result.error}` : result.error}</p>
      <button type="button" className={styles.secondary} onClick={() => {
        setResult((previous) => ({ ...previous, error: '' }));
        setRetry((current) => current + 1);
      }}>Retry roster</button>
    </div>}
    {result.students && (result.students.length ? <ul className={styles.roster} aria-label="Deployed students">
      {result.students.map((student) => <li key={student.student_id}>
        <span className={styles.studentSummary}>
          <strong>{[student.first_name, student.last_name].filter(Boolean).join(' ')}</strong>
          <small>{[student.student_number, student.track_strand, student.section].filter(Boolean).join(' · ')}</small>
        </span>
        {student.deployment_ended_on && <small>Placement ended {formatDate(student.deployment_ended_on)}</small>}
      </li>)}
    </ul> : <p className={styles.hint}>No deployed students for this institution.</p>)}
  </DeploymentDialog>;
}

export default function DeploymentBatches() {
  const [params, setParams] = useSearchParams();
  const [result, setResult] = useState({ loading: true });
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState(null);

  useEffect(() => {
    let active = true;
    partnerDeploymentApi('coordinator', '/batches').then(
      ({ batches }) => { if (active) setResult({ batches }); },
      (error) => { if (active) setResult((previous) => ({ ...previous, loading: false, error: error.message })); },
    );
    return () => { active = false; };
  }, [revision]);

  useEffect(() => {
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') setRevision((current) => current + 1);
    };
    const interval = window.setInterval(refreshVisible, 30000);
    window.addEventListener('focus', refreshVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshVisible);
    };
  }, []);

  const batches = (result.batches || []).map((batch) => ({
    ...batch, year: yearFormat.format(new Date(batch.created_at)),
  }));
  const years = [...new Set(batches.map(({ year }) => year))].sort((a, b) => Number(b) - Number(a));
  const linkedBatch = params.get('batch');
  const linkedBatchRecord = batches.find(({ id }) => String(id) === linkedBatch);
  const selectedYear = params.get('year');
  const yearFilter = linkedBatchRecord?.year || (years.includes(selectedYear) ? selectedYear : '');
  const batchOptions = yearFilter ? batches.filter(({ year }) => year === yearFilter) : batches;
  const scopedBatches = linkedBatchRecord ? [linkedBatchRecord] : batchOptions;
  const search = params.get('search') || '';
  const query = search.trim().toLowerCase();
  const visibleBatches = query ? scopedBatches.map((batch) => ({
    ...batch,
    deployments: batch.deployments.filter(({ partner_name }) => partner_name.toLowerCase().includes(query)),
  })).filter(({ deployments }) => deployments.length) : scopedBatches;
  const showLinkedBatch = Boolean(linkedBatchRecord);
  const deployment = batches.find(({ id }) => id === selected?.batchId)?.deployments
    .find(({ request_id }) => request_id === selected.requestId);

  useEffect(() => {
    if (showLinkedBatch) document.getElementById(`deployment-batch-${linkedBatch}`)?.scrollIntoView({ block: 'nearest' });
  }, [linkedBatch, showLinkedBatch]);

  function updateFilters(fields) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(fields)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    }, { replace: true, preventScrollReset: true });
  }

  return <main className={`${styles.page} ${styles.coordinatorPage}`}>
    <header className={`${styles.header} ${styles.batchPageHeader}`}>
      <div>
        <h1>Batches</h1>
        <p>Monitor deployed partner institutions, schedules, and attendance.</p>
      </div>
      <div className={styles.batchHeaderActions}>
        <CoordinatorArchiveLink batches />
        {years.length > 0 && <label className={styles.batchHeaderFilter}>Deployment year
          <select value={yearFilter} onChange={(event) => updateFilters({ year: event.target.value, batch: '' })}>
            <option value="">All years</option>
            {years.map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
        </label>}
        {batchOptions.length > 0 && <label className={styles.batchHeaderFilter}>Batch
          <select value={linkedBatchRecord ? linkedBatch : ''} onChange={(event) => updateFilters({ batch: event.target.value, year: yearFilter })}>
            <option value="">All batches</option>
            {batchOptions.map((batch) => <option key={batch.id} value={batch.id}>{batch.name}</option>)}
          </select>
        </label>}
        {batches.length > 0 && <label className={`${styles.batchHeaderFilter} ${styles.batchPartnerSearch}`}>Search partner name
          <input type="search" value={search} maxLength={255} onChange={(event) => updateFilters({ search: event.target.value })} />
        </label>}
        <Link className={styles.primary} to="/dashboard/coordinator/deployment?stage=completed">Create Batch</Link>
      </div>
    </header>
    {result.loading && <p role="status">Loading batches…</p>}
    {result.error && <p className={styles.error} role="alert">{result.error}</p>}
    {result.batches && !result.error && linkedBatch && !linkedBatchRecord && <div className={styles.actions}>
      <p className={styles.notice} role="status">The linked batch is unavailable.</p>
      <button type="button" className={styles.secondary} onClick={() => updateFilters({ batch: '', year: '', search: '' })}>Show all batches</button>
    </div>}
    {visibleBatches.map((batch) => <BatchSection key={batch.id} batch={batch} onOpen={setSelected} searching={Boolean(query)} />)}
    {result.batches && batches.length === 0 && <p className={styles.hint}>No batches have been deployed yet.</p>}
    {batches.length > 0 && query && visibleBatches.length === 0 && <p className={styles.hint} role="status">No partners match this search.</p>}
    {deployment && <BatchRosterDialog key={`${selected.batchId}:${deployment.request_id}`} batchId={selected.batchId} deployment={deployment} revision={revision}
      onClose={() => setSelected(null)} />}
  </main>;
}
