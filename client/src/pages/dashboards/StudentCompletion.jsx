import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { exportStudentCompletion, getStudentCompletion } from '../../api/evaluationApi';
import CoordinatorExportButton from '../../components/CoordinatorExportButton';
import exportStyles from '../../components/CoordinatorExportButton.module.css';
import { CoordinatorArchiveLink } from './coordinatorDashboard/CoordinatorArchive';
import layout from './coordinatorDashboard/DeployedStudentProgress.module.css';
import styles from './StudentCompletion.module.css';

const pageSize = 25;
const hoursFormat = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 2 });
const batchKey = (student) => student.coordinator_batch_id == null
  ? `batchId:${student.batch_id}`
  : `coordinatorBatchId:${student.coordinator_batch_id}`;

function StatusBadge({ complete, children }) {
  return <span className={styles.badge} data-complete={complete}>{children}</span>;
}

export default function StudentCompletion({ sidebarFilters, coordinatorArchive = false }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [partnerId, setPartnerId] = useState('');
  const [batch, setBatch] = useState('');
  const [page, setPage] = useState(1);
  const term = search.trim().toLowerCase();

  useEffect(() => {
    const controller = new AbortController();
    getStudentCompletion(controller.signal, sidebarFilters).then(
      ({ students }) => { if (!controller.signal.aborted) setResult({ students }); },
      (error) => { if (!controller.signal.aborted) setResult({ error: error.message }); },
    );
    return () => controller.abort();
  }, [attempt, sidebarFilters]);

  const students = result?.students ?? [];
  const partners = [...new Map(students.map((student) => [student.partner_id, student.partner_name]))]
    .sort((a, b) => a[1].localeCompare(b[1]));
  const atPartner = partnerId ? students.filter((student) => String(student.partner_id) === partnerId) : students;
  const batches = [...new Map(atPartner.map((student) => [batchKey(student), student]))]
    .sort((a, b) => a[1].batch_name.localeCompare(b[1].batch_name, undefined, { numeric: true }));
  const matching = atPartner.filter((student) =>
    (!batch || batchKey(student) === batch) &&
    (student.student_name.toLowerCase().includes(term) || String(student.student_number ?? '').toLowerCase().includes(term)));
  const complete = matching.filter((student) => student.complete).length;
  const filters = [
    { value: 'all', label: 'All students', count: matching.length },
    { value: 'complete', label: 'Complete', count: complete },
    { value: 'incomplete', label: 'Incomplete', count: matching.length - complete },
  ];
  const filtered = status === 'all' ? matching : matching.filter((student) => student.complete === (status === 'complete'));
  const lastPage = Math.max(1, Math.ceil(filtered.length / pageSize));
  const start = (page - 1) * pageSize;
  const visible = filtered.slice(start, start + pageSize);

  function retry() {
    setResult(null);
    setPage(1);
    setAttempt((value) => value + 1);
  }

  function changePartner(event) {
    const nextPartner = event.target.value;
    setPartnerId(nextPartner);
    if (nextPartner && batch && !students.some((student) =>
      String(student.partner_id) === nextPartner && batchKey(student) === batch)) setBatch('');
    setPage(1);
  }

  function exportReport(format) {
    const params = { ...sidebarFilters, search: search.trim(), status };
    if (partnerId) params.partnerId = partnerId;
    if (!sidebarFilters && batch) {
      const [field, id] = batch.split(':');
      params[field] = id;
    }
    return exportStudentCompletion(params, format);
  }

  return (
    <section className={layout.page} aria-labelledby="student-completion-title">
      <header className={layout.header}>
        <div>
          <h1 id="student-completion-title">Student Completion</h1>
          <p>Students are complete when their requirements are approved, they earn their required immersion hours, and their supervisor submits an evaluation.</p>
        </div>
        <div className={exportStyles.actions}>
          {coordinatorArchive && <><CoordinatorArchiveLink /><CoordinatorArchiveLink manage /></>}
          <CoordinatorExportButton disabled={filtered.length === 0}
            message="Download all students matching the current filters."
            onExport={exportReport} />
        </div>
      </header>

      <div className={layout.panel}>
        <div className={`${layout.filters} ${styles.controls}`}>
          <div className={styles.statusFilters} role="group" aria-label="Filter by completion status">
            {filters.map(({ value, label, count }) => (
              <button type="button" className={styles.filterButton} key={value} aria-pressed={status === value}
                onClick={() => { setStatus(value); setPage(1); }}>
                {label}{result?.students && <span>{count.toLocaleString()}</span>}
              </button>
            ))}
          </div>
          <label>Find a student
            <span className={layout.searchField}>
              <Search size={17} aria-hidden="true" />
              <input type="search" value={search} maxLength={150} placeholder="Name or student number"
                onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
            </span>
          </label>
          <label>Partner Institution
            <select value={partnerId} onChange={changePartner}>
              <option value="">All partner institutions</option>
              {partners.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
            </select>
          </label>
          {!sidebarFilters && <label>Batch
            <select value={batch} onChange={(event) => { setBatch(event.target.value); setPage(1); }}>
              <option value="">All batches</option>
              {batches.map(([key, student]) => (
                <option value={key} key={key}>{student.batch_name}
                  {batches.some(([otherKey, other]) => otherKey !== key && other.batch_name === student.batch_name)
                    && ` · ${student.batch_label}`}
                </option>
              ))}
            </select>
          </label>}
        </div>

        {!result && <p className={layout.state} role="status">Loading student completion…</p>}
        {result?.error && <div className={layout.state} role="alert">
          <p>{result.error}</p>
          <button type="button" className={layout.button} onClick={retry}>Retry</button>
        </div>}
        {result?.students && visible.length === 0 && <p className={layout.state} role="status">
          {term || status !== 'all' || partnerId || batch ? 'No students match these filters.' : 'No deployed students are assigned to you.'}
        </p>}
        {visible.length > 0 && <>
          <div className={layout.tableScroll} role="region" aria-label="Student completion list" tabIndex={0}>
            <table className={layout.table}>
              <thead><tr>
                <th scope="col">Student</th><th scope="col">Deployment</th><th scope="col">Requirements</th>
                <th scope="col">Immersion hours</th><th scope="col">Documentation</th>
                <th scope="col">Supervisor evaluation</th><th scope="col">Overall status</th>
              </tr></thead>
              <tbody>{visible.map((student) => (
                <tr key={`${student.student_id}:${student.period_id ?? ''}`}>
                  <th scope="row">{student.student_name}<small>{student.student_number}</small></th>
                  <td>
                    <strong>{student.partner_name}</strong>
                    {student.batch_name !== student.batch_label && <small>{student.batch_name}</small>}
                    <small>{student.batch_label}</small>
                  </td>
                  <td>
                    {student.requirements.complete ? 'Approved' : student.requirements.displayStatus}
                    {student.requirements.total > 0 && <small>{student.requirements.approved} / {student.requirements.total} approved</small>}
                  </td>
                  <td>
                    {hoursFormat.format(student.hours.credited)}
                    {student.hours.required > 0 ? ` / ${hoursFormat.format(student.hours.required)}` : ''} hours
                    <small>{student.hoursComplete ? 'Hours complete'
                      : student.hours.required > 0 ? `${hoursFormat.format(student.hours.remaining)} hours remaining` : 'Hour target unavailable'}</small>
                  </td>
                  <td>{student.documentation.total > 0
                    ? `${student.documentation.completed} / ${student.documentation.total} reviewed`
                    : '—'}</td>
                  <td><StatusBadge complete={student.evaluated}>{student.evaluated ? 'Evaluated' : 'Pending'}</StatusBadge></td>
                  <td><StatusBadge complete={student.complete}>{student.complete ? 'Complete' : 'Incomplete'}</StatusBadge></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <footer className={layout.footer}>
            <span role="status">Showing {start + 1}–{start + visible.length} of {filtered.length} students</span>
            {lastPage > 1 && <nav className={layout.pagination} aria-label="Student completion pages">
              <button type="button" className={layout.button} disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button type="button" className={layout.button} disabled={page === lastPage} onClick={() => setPage(page + 1)}>Next</button>
            </nav>}
          </footer>
        </>}
      </div>
    </section>
  );
}
