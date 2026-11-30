import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Archive } from 'lucide-react';
import { changeCoordinatorArchive, downloadCoordinatorArchiveFile, getCoordinatorArchive,
  getCoordinatorArchivedStudent } from '../../../api/coordinatorApi';
import { DeploymentDialog } from '../PartnerDeployments';
import layout from './DeployedStudentProgress.module.css';
import styles from './CoordinatorArchive.module.css';

const archivePath = '/dashboard/coordinator/archived-records';
const dates = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' });

function dateLabel(value) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? dates.format(date) : '—';
}

export function CoordinatorArchiveLink({ batches = false, manage = false, batchId }) {
  const params = new URLSearchParams();
  if (batches) params.set('view', 'batches');
  if (manage) params.set('mode', 'manage');
  if (batchId) params.set('batch', batchId);
  const label = manage ? batches ? 'Archive batch' : 'Archive finished records' : 'Archived Records';
  return <Link className={styles.link} to={{ pathname: archivePath, search: params.toString() }}>
    <Archive size={16} aria-hidden="true" /> {label}
  </Link>;
}

function BatchRoster({ batch }) {
  return <ul className={styles.list}>
    {batch.deployments.map((deployment) => <li className={styles.card} key={deployment.id}>
      <strong>{deployment.partner}</strong>
      <p>{deployment.status} · Last workday {dateLabel(deployment.finalDay)}</p>
      {deployment.members.length === 0 && <p>No students were placed.</p>}
      <ul>
        {deployment.members.map(({ id, name, number, endedOn }) => <li key={id}>
          {name} · {number}{endedOn && ` · Placement ended ${dateLabel(endedOn)}`}
        </li>)}
      </ul>
    </li>)}
  </ul>;
}

function StudentHistory({ recordKey }) {
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  const [downloadError, setDownloadError] = useState('');
  const [downloading, setDownloading] = useState(null);
  useEffect(() => {
    const request = new AbortController();
    getCoordinatorArchivedStudent(recordKey, request.signal).then(
      (record) => { if (!request.signal.aborted) setResult({ record }); },
      (error) => { if (!request.signal.aborted) setResult({ error: error.message }); },
    );
    return () => request.abort();
  }, [recordKey, revision]);

  async function download(file) {
    setDownloadError('');
    setDownloading(file.id);
    try {
      await downloadCoordinatorArchiveFile(recordKey, file);
    } catch (error) {
      setDownloadError(error.message);
    } finally {
      setDownloading(null);
    }
  }

  if (!result) return <p role="status">Loading archived student…</p>;
  if (result.error) return <div role="alert">{result.error}{' '}
    <button type="button" className={styles.button} onClick={() => {
      setResult(null);
      setRevision((value) => value + 1);
    }}>Retry</button></div>;
  const { year, status, reviewedAt, partner, batch, progress, checklist } = result.record;
  return <>
    <p>{year} · {partner} · {batch}</p>
    <p>{status} · Requirements reviewed {dateLabel(reviewedAt)}</p>
    <p>{progress.hours.credited} of {progress.hours.required} hours credited · {progress.attendance.completed} of {progress.attendance.total} attendance days complete</p>
    <p>{progress.documentation.completed} of {progress.documentation.total} documentation entries reviewed</p>
    <details>
      <summary>Attendance and credited hours</summary>
      <div className={layout.tableScroll}><table className={styles.workdays}>
        <thead><tr><th scope="col">Date</th><th scope="col">Attendance</th><th scope="col">Hours credited</th></tr></thead>
        <tbody>{progress.days.map((day) => <tr key={day.date}>
          <td>{dateLabel(day.date)}</td><td>{day.attendance}</td><td>{day.credited}</td>
        </tr>)}</tbody>
      </table></div>
    </details>
    <h3>Requirements checklist</h3>
    {downloadError && <p role="alert">{downloadError}</p>}
    <ul className={styles.list}>
      {checklist.map((item) => <li key={item.id} className={styles.card}>
        <strong>{item.name}</strong>
        <p>{item.status ? `${item.status} · ${dateLabel(item.reviewed_at)}` : 'No decision saved'}</p>
        {item.feedback && <p>{item.feedback}</p>}
        {item.documents.map((file) => <p key={file.id}>{file.available
          ? <button type="button" className={styles.button} disabled={downloading !== null} onClick={() => download(file)}>
            {downloading === file.id ? 'Downloading…' : `Download ${file.name || 'file'}`}
          </button> : `${file.name || 'Attachment'} · File unavailable`}</p>)}
      </li>)}
    </ul>
  </>;
}

export default function CoordinatorArchive() {
  const [params, setParams] = useSearchParams();
  const batches = params.get('view') === 'batches';
  const manage = params.get('mode') === 'manage';
  const linkedBatch = params.get('batch');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [selectedYear, setYear] = useState(() => params.get('year') || '');
  const [search, setSearch] = useState('');
  const [checked, setChecked] = useState([]);
  const [detail, setDetail] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const view = params.toString();
  const [previousView, setPreviousView] = useState(view);

  if (previousView !== view) {
    setPreviousView(view);
    setChecked([]);
    setSearch('');
    setDetail(null);
    setConfirm(null);
    const requestedYear = params.get('year');
    if (requestedYear) setYear(requestedYear);
  }

  useEffect(() => {
    const request = new AbortController();
    getCoordinatorArchive(request.signal).then(
      (archive) => { if (!request.signal.aborted) setData(archive); },
      (failure) => { if (!request.signal.aborted) setError(failure.message); },
    );
    return () => request.abort();
  }, [revision]);

  const rows = (batches ? manage ? data?.batches : data?.archivedBatches : manage ? data?.students : data?.archivedStudents) || [];
  const scoped = linkedBatch && batches ? rows.filter(({ key }) => key.split(':')[0] === linkedBatch) : rows;
  const years = [...new Set(scoped.map(({ year }) => year))].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  const year = years.includes(selectedYear) ? selectedYear : years[0] || '';
  const schoolYear = scoped.filter((row) => row.year === year);
  const term = search.trim().toLowerCase();
  const visible = schoolYear.filter((row) => {
    const terms = batches ? [row.label, ...row.deployments.map(({ partner }) => partner)] : [row.studentName, row.studentNumber];
    return terms.some((value) => String(value || '').toLowerCase().includes(term));
  });
  const selected = schoolYear.filter(({ key }) => checked.includes(key));
  const visibleKeys = new Set(visible.map(({ key }) => key));
  const hiddenSelection = selected.filter(({ key }) => !visibleKeys.has(key)).length;

  function switchView(newBatches, newManage) {
    setParams({ ...(newBatches ? { view: 'batches' } : {}), ...(newManage ? { mode: 'manage' } : {}) });
    setChecked([]);
    setSearch('');
    setNotice('');
  }

  function refresh() {
    setError('');
    setData(null);
    setRevision((value) => value + 1);
  }

  function review(action, rows) {
    setError('');
    setConflict(false);
    setConfirm({ action, rows, year, kind: batches ? 'batch' : 'student' });
  }

  async function save() {
    const { action, kind, year, rows } = confirm;
    setBusy(true);
    setError('');
    try {
      await changeCoordinatorArchive({ action, kind, year, keys: rows.map(({ key }) => key),
        ...(kind === 'batch' && action === 'archive' ? { members: rows[0].affectedStudents.map(({ key }) => key) } : {}) });
      setConfirm(null);
      setChecked([]);
      setYear(year);
      setSearch('');
      setNotice(action === 'archive' ? 'Records archived.' : 'Records restored.');
      setParams({ ...(kind === 'batch' ? { view: 'batches' } : {}), ...(action === 'restore' ? { mode: 'manage' } : {}) });
      refresh();
    } catch (failure) {
      setError(failure.message);
      setConflict(failure.status === 409 || failure.status === 404);
    } finally {
      setBusy(false);
    }
  }

  return <section className={layout.page} aria-labelledby="coordinator-archive-title">
    <header className={layout.header}>
      <div><h1 id="coordinator-archive-title">Archived Records</h1><p>Find coordinator records by school year and restore them to the working lists.</p></div>
    </header>
    <section className={layout.panel} aria-label="Coordinator archive">
      <div className={styles.toolbar}>
        <div className={styles.group} role="group" aria-label="Record type">
          <button className={styles.button} type="button" aria-pressed={!batches} onClick={() => switchView(false, manage)}>Students</button>
          <button className={styles.button} type="button" aria-pressed={batches} onClick={() => switchView(true, manage)}>Batches</button>
        </div>
        <div className={styles.group} role="group" aria-label="Record view">
          <button className={styles.button} type="button" aria-pressed={!manage} onClick={() => switchView(batches, false)}>Archived</button>
          <button className={styles.button} type="button" aria-pressed={manage} onClick={() => switchView(batches, true)}>
            {batches ? 'Review batches for archive' : 'Finished students'}
          </button>
        </div>
      </div>
      {years.length > 0 && <div className={layout.filters}>
        <label>School year<select value={year} onChange={(event) => { setYear(event.target.value); setChecked([]); }}>
          {years.map((option) => <option key={option}>{option}</option>)}
        </select></label>
        <label>{batches ? 'Search batches or partners' : 'Search students'}
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
      </div>}
      <div className={styles.content}>
        {notice && <p role="status">{notice}</p>}
        {!confirm && error && <p role="alert">{error}{' '}<button className={styles.button} type="button" onClick={refresh}>Retry</button></p>}
        {!data && !error && <p role="status">Loading records…</p>}
        {data && linkedBatch && batches && <button className={styles.button} type="button" onClick={() => switchView(true, manage)}>
          Show all batches
        </button>}
        {manage && !batches && schoolYear.length > 0 && <div className={styles.group}>
          <button className={styles.button} type="button" disabled={!selected.length} onClick={() => review('archive', selected)}>
            Archive selected{selected.length ? ` (${selected.length})` : ''}
          </button>
          <button className={styles.button} type="button" onClick={() => review('archive', schoolYear)}>
            Archive all eligible ({schoolYear.length})
          </button>
        </div>}
        {manage && !batches && hiddenSelection > 0 && <p role="status">
          {hiddenSelection} selected {hiddenSelection === 1 ? 'student is' : 'students are'} outside this search.
        </p>}
        {data && !visible.length && <p>{term ? 'No records match this search.' : 'No records in this view.'}</p>}
        <ul className={styles.list}>
          {visible.map((row) => <li className={`${styles.card} ${styles.row}`} key={row.key}>
            {manage && !batches && <label className={styles.check}>
              <input type="checkbox" checked={checked.includes(row.key)} aria-label={`Select ${row.studentName}`}
                onChange={(event) => setChecked((current) => event.target.checked ? [...current, row.key] : current.filter((key) => key !== row.key))} />
            </label>}
            <div>
              <strong>{batches ? row.label : row.studentName}</strong>
              <p>{batches ? `${row.year} · ${row.deployments.length} deployments` : `${row.studentNumber || '—'} · ${row.year} · ${row.partner || row.batch}`}</p>
              {row.archivedAt && <p>Archived {dateLabel(row.archivedAt)}</p>}
              {row.retired && <p>School-wide retirement · Read-only</p>}
              {!row.retired && row.batchKey && <p>Restore the batch before restoring this student.{' '}
                <Link to={{ pathname: archivePath, search: new URLSearchParams({
                  view: 'batches', batch: row.batchKey.split(':')[0], year: row.year,
                }).toString() }}>View archived batch</Link>
              </p>}
              {batches && manage && row.blockers.length > 0 && <ul>{row.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>}
            </div>
            <div className={styles.group}>
              {(!manage || batches) && <button className={styles.button} type="button" onClick={() => setDetail({ row, batches })}>
                {batches ? 'View roster' : 'View record'}
              </button>}
              {manage ? <button className={styles.button} type="button" disabled={batches && !row.eligible} onClick={() => review('archive', [row])}>
                {batches ? 'Archive batch' : 'Archive finished record'}
              </button> : <button className={styles.button} type="button" disabled={row.retired || Boolean(row.batchKey)} onClick={() => review('restore', [row])}>
                Restore {batches ? 'batch' : 'record'}
              </button>}
            </div>
          </li>)}
        </ul>
      </div>
    </section>
    {detail && <DeploymentDialog title={detail.batches ? detail.row.label : detail.row.studentName} onClose={() => setDetail(null)}>
      {detail.batches ? <BatchRoster batch={detail.row} /> : <StudentHistory recordKey={detail.row.key} />}
    </DeploymentDialog>}
    {confirm && <DeploymentDialog title={`${confirm.action === 'archive' ? 'Archive' : 'Restore'} ${confirm.kind === 'batch' ? 'batch' : 'student records'}`}
      busy={busy} cancelLabel={conflict ? 'Review selection' : 'Back'} onClose={() => {
        setConfirm(null);
        if (conflict) {
          setChecked([]);
          refresh();
        }
        else setError('');
      }} confirmButton={<button className={styles.button} type="button" disabled={busy || conflict} onClick={save}>
        {busy ? 'Saving…' : confirm.action === 'archive' ? 'Confirm archive' : 'Confirm restore'}
      </button>}>
      <p>School year {confirm.year}</p>
      {error && <p role="alert">{error}</p>}
      <ul className={styles.list}>{confirm.rows.map((row) => <li className={styles.card} key={row.key}>
        <strong>{row.label || row.studentName}</strong>{row.studentNumber && ` · ${row.studentNumber}`}
        {confirm.kind === 'batch' && confirm.action === 'archive' && <>
          <p>{row.affectedStudents.length} student records will move to history with this batch.</p>
          <ul>{row.affectedStudents.map(({ key, name, number }) => <li key={key}>{name} · {number}</li>)}</ul>
        </>}
        {confirm.kind === 'batch' && confirm.action === 'restore' && <p>Individually archived students can be restored from Students.</p>}
      </li>)}</ul>
    </DeploymentDialog>}
  </section>;
}
