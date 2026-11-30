import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { exportDeployedStudentProgress, getDeployedStudentProgress, getDeploymentStudentProgress } from '../../../api/coordinatorApi';
import CoordinatorExportButton from '../../../components/CoordinatorExportButton';
import exportStyles from '../../../components/CoordinatorExportButton.module.css';
import { CoordinatorArchiveLink } from './CoordinatorArchive';
import { DeploymentDialog } from '../PartnerDeployments';
import styles from './DeployedStudentProgress.module.css';

const numberFormat = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat('en-PH', { timeZone: 'UTC', dateStyle: 'medium' });
const displayDate = (value) => dateFormat.format(new Date(`${value}T00:00:00Z`));

function hourLabel({ credited, required }) {
  const earned = numberFormat.format(credited);
  return required > 0 ? `${earned} / ${numberFormat.format(required)} hours` : `${earned} hours credited`;
}

function completedLabel({ completed, total }) {
  return total > 0 ? `${completed} / ${total}` : '—';
}

function ProgressDetail({ placement, onClose }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const { batch_id: batchId, student_id: studentId } = placement;
  useEffect(() => {
    const controller = new AbortController();
    getDeploymentStudentProgress(batchId, studentId, controller.signal).then(
      ({ student }) => { if (!controller.signal.aborted) setResult({ student }); },
      (error) => { if (!controller.signal.aborted) setResult({ error: error.message }); },
    );
    return () => controller.abort();
  }, [batchId, studentId, attempt]);

  const student = result?.student;
  return (
    <DeploymentDialog title={placement.student_name} onClose={onClose}>
      <p className={styles.detailMeta}>
        {[placement.student_number, placement.batch_label, placement.partner_name].filter(Boolean).join(' · ')}
      </p>
      {!result && <p role="status">Loading student progress…</p>}
      {result?.error && <div className={styles.error} role="alert">
        <p>{result.error}</p>
        <button type="button" className={styles.button} onClick={() => { setResult(null); setAttempt((value) => value + 1); }}>Retry</button>
      </div>}
      {student && <>
        <dl className={styles.detailStats}>
          <div>
            <dt>Immersion hours</dt>
            <dd>{hourLabel(student.hours)}</dd>
            <dd className={styles.muted}>{student.hours.required > 0
              ? `${numberFormat.format(student.hours.remaining)} hours remaining` : 'Hour requirement unavailable'}</dd>
          </div>
          <div>
            <dt>Requirements</dt>
            <dd>{student.requirements.displayStatus}</dd>
            {student.requirements.total > 0 && <dd className={styles.muted}>
              {student.requirements.approved} of {student.requirements.total} approved
            </dd>}
          </div>
          <div>
            <dt>Documentation reviewed</dt>
            <dd>{completedLabel(student.documentation)}</dd>
          </div>
        </dl>
        {student.requirements.checklist?.length > 0 && (
          <details className={styles.checklist}>
            <summary>Requirement checklist</summary>
            <ul>{student.requirements.checklist.map((item) => (
              <li key={item.id}><span>{item.name}</span><strong>{item.status === 'APPROVED' ? 'Approved' : item.status}</strong></li>
            ))}</ul>
          </details>
        )}
        <h3 className={styles.detailHeading}>Workday records</h3>
        {student.days.length === 0 ? <p>No workdays are available for this placement.</p> : (
          <div className={styles.tableScroll} role="region" aria-label="Workday records" tabIndex={0}>
            <table className={`${styles.table} ${styles.workdayTable}`}>
              <thead><tr><th scope="col">Date</th><th scope="col">Attendance</th><th scope="col">Hours credited</th><th scope="col">Documentation</th></tr></thead>
              <tbody>{student.days.map((day) => (
                <tr key={day.date}>
                  <th scope="row">{displayDate(day.date)}{day.makeup && <small>Make-up day</small>}</th>
                  <td>{day.attendance}</td>
                  <td>{numberFormat.format(day.credited)}</td>
                  <td className={styles.documentationStatus}>{day.documentation.replaceAll('_', ' ')}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </>}
    </DeploymentDialog>
  );
}

export default function DeployedStudentProgress() {
  const [search, setSearch] = useState('');
  const [batchId, setBatchId] = useState('');
  const [partnerId, setPartnerId] = useState('');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const [activePlacement, setActivePlacement] = useState(null);
  const term = search.trim();
  const requestKey = JSON.stringify([term, batchId, partnerId, page, attempt]);
  const current = result?.key === requestKey ? result : null;
  const roster = current?.data;
  const deploymentOptions = result?.data?.deployments ?? result?.deployments ?? [];
  const partnerOptions = [...new Map(deploymentOptions.map((batch) => [batch.partner_id, batch.partner_name]))];
  const visibleDeployments = partnerId
    ? deploymentOptions.filter((batch) => String(batch.partner_id) === partnerId)
    : deploymentOptions;

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getDeployedStudentProgress({ search: term, batchId, partnerId, page }, controller.signal).then(
        (data) => {
          if (controller.signal.aborted) return;
          const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
          if (page > lastPage) setPage(lastPage);
          else setResult({ key: requestKey, data });
        },
        (error) => {
          if (!controller.signal.aborted) setResult((previous) => ({ key: requestKey, error: error.message, deployments: previous?.data?.deployments ?? previous?.deployments }));
        },
      );
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [term, batchId, partnerId, page, requestKey]);

  const hasFilters = Boolean(term || batchId || partnerId);
  const lastPage = roster ? Math.max(1, Math.ceil(roster.total / roster.pageSize)) : 1;

  return (
    <section className={styles.page} aria-labelledby="deployed-progress-title">
      <header className={styles.header}>
        <div>
          <h1 id="deployed-progress-title">Deployed Student Progress</h1>
          <p>Track immersion hours, attendance, and documentation reviews for students in your deployments.</p>
        </div>
        <div className={exportStyles.actions}>
          <CoordinatorArchiveLink />
          <CoordinatorExportButton disabled={!roster?.total}
            onExport={(format) => exportDeployedStudentProgress({ search: term, batchId, partnerId }, format)}
            message="Download all placements matching the current filters." />
        </div>
      </header>

      <div className={styles.panel}>
        <div className={styles.filters} role="search" aria-label="Filter deployed students">
          <label>Find a student
            <span className={styles.searchField}>
              <Search size={17} aria-hidden="true" />
              <input type="search" placeholder="Name or student number" maxLength={150} value={search}
                onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
            </span>
          </label>
          <label>Partner institution
            <select value={partnerId} onChange={(event) => {
              const selectedPartner = event.target.value;
              setPartnerId(selectedPartner);
              if (selectedPartner && !deploymentOptions.some((batch) =>
                String(batch.batch_id) === batchId && String(batch.partner_id) === selectedPartner)) {
                setBatchId('');
              }
              setPage(1);
            }}>
              <option value="">All partner institutions</option>
              {partnerOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label>Deployment
            <select value={batchId} onChange={(event) => { setBatchId(event.target.value); setPage(1); }}>
              <option value="">All deployments</option>
              {visibleDeployments.map((batch) => <option key={batch.batch_id} value={batch.batch_id}>
                {batch.batch_label} · {batch.partner_name}
              </option>)}
            </select>
          </label>
          {hasFilters && <button className={styles.button} type="button"
            onClick={() => { setSearch(''); setBatchId(''); setPartnerId(''); setPage(1); }}>Clear filters</button>}
        </div>

        {!current && <p className={styles.state} role="status">Loading deployed students…</p>}
        {current?.error && <div className={styles.state} role="alert">
          <p>{current.error}</p>
          <button type="button" className={styles.button} onClick={() => setAttempt((value) => value + 1)}>Retry</button>
        </div>}
        {roster && roster.students.length === 0 && <div className={styles.state} role="status">
          <strong>{hasFilters ? 'No students match your filters' : 'No deployed students yet'}</strong>
          {!hasFilters && <p>Students appear here after they are assigned to a deployment.</p>}
        </div>}
        {roster?.students.length > 0 && <>
          <div className={styles.tableScroll} role="region" aria-label="Deployed students" tabIndex={0}>
            <table className={styles.table}>
              <thead>
                <tr><th scope="col">Student</th><th scope="col">Deployment</th><th scope="col">Immersion hours</th>
                  <th scope="col">Attendance days</th><th scope="col">Documentation reviewed</th><th scope="col">Requirements approved</th></tr>
              </thead>
              <tbody>{roster.students.map((student) => {
                const status = student.placement_status;
                return (
                  <tr key={`${student.batch_id}:${student.student_id}`}>
                    <th scope="row">
                      <button type="button" className={styles.studentLink} aria-haspopup="dialog"
                        aria-label={`View progress for ${student.student_name}`} onClick={() => setActivePlacement(student)}>
                        {student.student_name}
                      </button>
                      <small>{[student.student_number, student.track_strand].filter(Boolean).join(' · ')}</small>
                    </th>
                    <td><strong>{student.partner_name}</strong><small>{student.batch_label}</small></td>
                    <td className={styles.hours}>
                      <strong>{hourLabel(student.hours)}</strong>
                      {student.hours.required > 0 && <progress max={student.hours.required}
                        value={Math.min(student.hours.credited, student.hours.required)} aria-label={`Immersion hours for ${student.student_name}`} />}
                      <small className={styles.placementStatus} data-status={status}>{status}</small>
                    </td>
                    <td>{completedLabel(student.attendance)}</td>
                    <td>{completedLabel(student.documentation)}</td>
                    <td>{student.requirements.total > 0 ? `${student.requirements.approved} / ${student.requirements.total}` : '—'}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          <footer className={styles.footer}>
            <span role="status">Showing {(page - 1) * roster.pageSize + 1}–{(page - 1) * roster.pageSize + roster.students.length} of {roster.total} placements</span>
            {lastPage > 1 && <nav className={styles.pagination} aria-label="Student progress pages">
              <button type="button" className={styles.button} disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button type="button" className={styles.button} disabled={page === lastPage} onClick={() => setPage(page + 1)}>Next</button>
            </nav>}
          </footer>
        </>}
      </div>
      {activePlacement && <ProgressDetail placement={activePlacement} onClose={() => setActivePlacement(null)} />}
    </section>
  );
}
