import { useEffect, useState } from 'react';
import { Archive, ArchiveRestore, Eye } from 'lucide-react';
import { getSupervisorArchivedBatch, getSupervisorStudentProgress, reviewSupervisorBatchArchive } from '../../../api/supervisorApi';
import { DeploymentDialog } from '../PartnerDeployments';
import styles from './SupervisorBatchArchive.module.css';

const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' });
function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value.length === 10 ? `${value}T00:00:00+08:00` : value);
  return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
}

function archiveWarnings(counts, teacher) {
  if (!counts) return [];
  return [
    [counts.missingEvaluations, 'missing evaluations'],
    [counts.incompleteHours, 'placements with incomplete hours'],
    [counts.pendingAppeals, 'open appeals'],
    ...(teacher ? [[counts.incompleteDocumentation, 'placements with unreviewed or missing documentation']] : []),
  ].filter(([count]) => count).map(([count, label]) => `${count} ${label}`);
}

function BatchName({ batch }) {
  return <div>
    <strong className={styles.name}>{batch.label}</strong>
    <span className={styles.meta}>{batch.deployments.map(({ partner_name }) => partner_name).join(', ')}</span>
  </div>;
}

function ArchiveConfirmation({ selection, year, changeArchive, close, loadReview, teacher }) {
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    loadReview(year, selection.map(({ key }) => key), controller.signal).then(
      ({ warnings }) => {
        if (!controller.signal.aborted) setReview(new Map(warnings.map((entry) => [entry.key, entry])));
      },
      (error) => { if (!controller.signal.aborted) setError(error.message); },
    );
    return () => controller.abort();
  }, [selection, year, attempt, loadReview]);

  async function archive() {
    setBusy(true);
    setError('');
    try {
      await changeArchive('archive', year, selection.map(({ key }) => key));
      close('Selected batches archived.');
    } catch (error) {
      setError(error.message);
      setBusy(false);
    }
  }

  return <DeploymentDialog title={selection.length === 1 ? 'Archive batch' : 'Archive batches'} busy={busy}
    onClose={() => close()} cancelLabel="Cancel"
    confirmButton={<button type="button" className={styles.primary} disabled={busy || !review}
      onClick={archive}>{busy ? 'Archiving…' : 'Confirm archive'}</button>}>
    <p>The following batches will move to Archived Batches for {year}.</p>
    <ul className={styles.confirmationList}>{selection.map((batch) => {
      const warnings = archiveWarnings(review?.get(batch.key), teacher);
      return <li key={batch.key}>
        <strong>{batch.label}</strong> · {batch.deployments.map(({ partner_name }) => partner_name).join(', ')}
        {warnings.length > 0 && <p>Still open · {warnings.join(', ')}</p>}
      </li>;
    })}</ul>
    {!review && !error && <p role="status">Checking evaluations, hours, and appeals…</p>}
    {error && <p role="alert" className={styles.error}>{error}{' '}
      {!review && <button type="button" className={styles.secondary} onClick={() => {
        setError('');
        setAttempt((value) => value + 1);
      }}>Retry</button>}
    </p>}
  </DeploymentDialog>;
}

function StudentDays({ student, batchId, batchKey, retired, loadStudent }) {
  const [result, setResult] = useState(null);
  async function loadDays() {
    setResult({ loading: true });
    try {
      const { student: detail } = await loadStudent(batchId, student.student_id, batchKey);
      setResult({ days: detail.days });
    } catch (error) {
      setResult({ error: error.message });
    }
  }
  const days = retired ? student.days : result?.days;
  return <details onToggle={(event) => {
    if (event.currentTarget.open && !retired && !result) void loadDays();
  }}>
    <summary>Daily records</summary>
    {result?.loading && <p role="status">Loading daily records…</p>}
    {result?.error && <p role="alert">{result.error}{' '}
      <button type="button" className={styles.secondary} onClick={loadDays}>Retry</button>
    </p>}
    {days && (days.length ? <div className={styles.dailyTableWrap}><table>
      <thead><tr><th>Date</th><th>Attendance</th><th>Documentation</th></tr></thead>
      <tbody>{days.map((day) => <tr key={day.date}><td>{formatDate(day.date)}</td>
        <td>{day.attendance}</td><td>{day.documentation}</td></tr>)}</tbody>
    </table></div> : <p>No daily records available.</p>)}
  </details>;
}

function ArchiveDetails({ batch, close, loadBatch, loadStudent }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loadBatch(batch.key, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult({ data }); },
      (error) => { if (!controller.signal.aborted) setResult({ error: error.message }); },
    );
    return () => controller.abort();
  }, [batch.key, attempt, loadBatch]);
  const retired = result?.data?.batch.retired ?? batch.retired;
  return <DeploymentDialog title={`${batch.label} · ${batch.year}`} onClose={close} className={styles.detailsDialog}>
    {retired && <p>The school-wide archive contains the remaining records for this batch.</p>}
    {!result && <p role="status">Loading batch records…</p>}
    {result?.error && <p role="alert" className={styles.error}>{result.error}{' '}
      <button type="button" className={styles.secondary} onClick={() => {
        setResult(null);
        setAttempt((value) => value + 1);
      }}>Retry</button>
    </p>}
    {result?.data && !result.data.deployments.length && <p>No deployment records are available.</p>}
    {result?.data?.deployments.map(({ batch: deployment, students }) => <section key={deployment.batch_id}>
      <h3>{deployment.partner_name || deployment.batch_label}</h3>
      {!students.length && <p>No student records are available.</p>}
      {students.map((student) => <article key={student.student_id} className={styles.student}>
        <strong>{[student.first_name, student.last_name].filter(Boolean).join(' ')}</strong>
        {student.student_number && <small>{student.student_number}</small>}
        <dl className={styles.metrics}>
          <div><dt>Attendance days</dt><dd>{student.attendance.completed}{student.attendance.total != null && ` / ${student.attendance.total}`}</dd></div>
          <div><dt>Documentation reviewed</dt><dd>{student.documentation.completed}{student.documentation.total != null && ` / ${student.documentation.total}`}</dd></div>
          {student.hours && <div><dt>Immersion hours</dt><dd>{student.hours.credited} / {student.hours.required}</dd></div>}
          <div><dt>Supervisor evaluation</dt><dd>{student.evaluation ? student.evaluation.overall_percentage != null
            ? `${student.evaluation.overall_percentage}%` : student.evaluation.overall_score : 'Pending'}</dd></div>
          {student.complete != null && <div><dt>Completion</dt><dd>{student.complete ? 'Complete' : 'Incomplete'}</dd></div>}
        </dl>
        <StudentDays student={student} batchId={deployment.batch_id} batchKey={batch.key}
          retired={retired} loadStudent={loadStudent} />
      </article>)}
    </section>)}
  </DeploymentDialog>;
}

const loadSupervisorStudent = (batchId, studentId) => getSupervisorStudentProgress(studentId, batchId);

export default function SupervisorBatchArchive({ batches, initialYear, error, retry, changeArchive,
  loadBatch = getSupervisorArchivedBatch, loadStudent = loadSupervisorStudent,
  loadReview = reviewSupervisorBatchArchive, teacher = false }) {
  const [selectedYear, setYear] = useState('');
  const [checked, setChecked] = useState([]);
  const [confirm, setConfirm] = useState(null);
  const [details, setDetails] = useState(null);
  const [restoring, setRestoring] = useState(null);
  const [message, setMessage] = useState('');
  const [mutationError, setMutationError] = useState('');
  const years = [...new Set((batches || []).map(({ year }) => year))].sort().reverse();
  const year = years.includes(selectedYear) ? selectedYear : years.includes(initialYear) ? initialYear : years[0];
  const matching = (batches || []).filter((batch) => batch.year === year);
  const available = matching.filter(({ archivedAt }) => !archivedAt);
  const archived = matching.filter(({ archivedAt }) => archivedAt);
  const eligible = available.filter(({ eligible }) => eligible);
  const selection = eligible.filter(({ key }) => checked.includes(key));

  async function restore(batch) {
    setRestoring(batch.key);
    setMutationError('');
    try {
      await changeArchive('restore', batch.year, [batch.key]);
    } catch (error) {
      setMutationError(error.message);
      setRestoring(null);
    }
  }

  function reviewArchive(selection) {
    setYear(year);
    setConfirm({ year, selection });
  }

  function closeConfirm(notice) {
    setConfirm(null);
    if (notice) {
      setChecked([]);
      setMessage(notice);
    }
  }

  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.headerText}>
        <h1>Archived Batches</h1>
        <p>Archive completed batches, review records, and restore batches to their original school year.</p>
      </div>
      {years.length > 0 && <label className={styles.yearFilter}>
        School year
        <select className={styles.select} value={year}
          onChange={(event) => { setYear(event.target.value); setChecked([]); setMessage(''); }}>
          {years.map((value) => <option key={value}>{value}</option>)}
        </select>
      </label>}
    </header>
    {message && <p role="status" className={styles.state}>{message}</p>}
    {(error || mutationError) && <p role="alert" className={styles.error}>{error || mutationError}{' '}
      {error && <button type="button" className={styles.secondary} onClick={retry}>Retry</button>}</p>}
    {!batches && !error && <p role="status" className={styles.state}>Loading batches…</p>}
    {batches && <section className={styles.section} aria-labelledby="available-batches">
      <div className={styles.sectionHeader}>
        <h2 id="available-batches">Available batches</h2>
        {available.length > 0 && <div className={styles.controls}>
          <button type="button" className={styles.secondary} disabled={!selection.length} onClick={() => reviewArchive(selection)}>
            Archive selected{selection.length > 0 && ` (${selection.length})`}
          </button>
          <button type="button" className={styles.primary} disabled={!eligible.length}
            onClick={() => reviewArchive(eligible)}><Archive size={16} aria-hidden="true" /> Archive all eligible</button>
        </div>}
      </div>
      <div className={styles.sectionBody}>
        {available.length > 0 ? <div className={styles.tableWrap}>
          <table className={styles.table} aria-labelledby="available-batches">
            <thead><tr><th scope="col">Batch and partner</th><th scope="col">Final workday</th>
              <th scope="col">Status</th><th scope="col">Action</th></tr></thead>
            <tbody>{available.map((batch) => <tr key={batch.key}>
              <td><BatchName batch={batch} /></td>
              <td data-label="Final workday">{formatDate(batch.finalDay)}</td>
              <td data-label="Status"><div>
                <span className={batch.eligible ? styles.ready : styles.pending}>
                  {batch.eligible ? 'Ready to archive' : 'Archive unavailable'}
                </span>
                {!batch.eligible && <ul className={styles.blockers}>
                  {batch.blockers.map((reason, index) => <li key={index}>{reason}</li>)}
                </ul>}
              </div></td>
              <td><div className={styles.controls}>
                <label className={styles.selection}>
                  <input type="checkbox" aria-label={`Select ${batch.label}`} checked={checked.includes(batch.key)}
                    disabled={!batch.eligible} onChange={(event) => setChecked((previous) => event.target.checked
                      ? [...previous, batch.key] : previous.filter((key) => key !== batch.key))} />
                  Select
                </label>
                <button type="button" className={styles.secondary} disabled={!batch.eligible}
                  onClick={() => reviewArchive([batch])}>Archive</button>
              </div></td>
            </tr>)}</tbody>
          </table>
        </div> : <p className={styles.state}>No available batches to archive.</p>}
      </div>
    </section>}
    {batches && <section className={styles.section} aria-labelledby="archived-records">
      <div className={styles.sectionHeader}><h2 id="archived-records">Archived records</h2></div>
      <div className={styles.sectionBody}>
        {archived.length ? <div className={styles.tableWrap}>
          <table className={styles.table} aria-labelledby="archived-records">
            <thead><tr><th scope="col">Batch and partner</th><th scope="col">Final workday</th>
              <th scope="col">Date archived</th><th scope="col">Action</th></tr></thead>
            <tbody>{archived.map((batch) => <tr key={batch.key}>
              <td><BatchName batch={batch} /></td>
              <td data-label="Final workday">{formatDate(batch.finalDay)}</td>
              <td data-label="Date archived">{formatDate(batch.archivedAt)}</td>
              <td>
                <div className={styles.controls}>
                  <button type="button" className={styles.secondary} onClick={() => setDetails(batch)}>
                    <Eye size={16} aria-hidden="true" /> View records
                  </button>
                  <button type="button" className={styles.primary} disabled={batch.retired || Boolean(restoring)}
                    onClick={() => restore(batch)}><ArchiveRestore size={16} aria-hidden="true" />
                    {restoring === batch.key ? 'Restoring…' : 'Restore batch'}
                  </button>
                </div>
                {batch.retired && <p className={styles.meta}>Restore is unavailable after the school-wide archive.</p>}
              </td>
            </tr>)}</tbody>
          </table>
        </div> : <p className={styles.state}>No archived batches yet.</p>}
      </div>
    </section>}
    {confirm && <ArchiveConfirmation selection={confirm.selection} year={confirm.year}
      changeArchive={changeArchive} close={closeConfirm} loadReview={loadReview} teacher={teacher} />}
    {details && <ArchiveDetails key={details.key} batch={details} close={() => setDetails(null)}
      loadBatch={loadBatch} loadStudent={loadStudent} />}
  </main>;
}
