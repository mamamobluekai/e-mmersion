import { useEffect, useState } from 'react';
import { Archive } from 'lucide-react';
import {
  changeTeacherFinishedRecords, downloadTeacherFinishedRecordFile, getTeacherFinishedRecord, getTeacherFinishedRecords,
} from '../../../api/coordinatorApi';
import { DeploymentDialog } from '../PartnerDeployments';
import styles from './FinishedStudentRecords.module.css';

const dates = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' });
function dateLabel(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? dates.format(date) : '—';
}

function FinishedRecordDetails({ recordKey }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [fileError, setFileError] = useState('');
  const [downloading, setDownloading] = useState(null);
  async function download(file) {
    setFileError('');
    setDownloading(file.id);
    try {
      await downloadTeacherFinishedRecordFile(recordKey, file);
    } catch (error) {
      setFileError(error.message);
    } finally {
      setDownloading(null);
    }
  }
  useEffect(() => {
    const request = new AbortController();
    getTeacherFinishedRecord(recordKey, request.signal).then(
      (record) => { if (!request.signal.aborted) setResult({ record }); },
      (error) => { if (!request.signal.aborted) setResult({ error: error.message }); },
    );
    return () => request.abort();
  }, [recordKey, attempt]);
  if (!result) return <p role="status">Loading saved checklist…</p>;
  if (result.error) return <p role="alert">{result.error}{' '}
    <button type="button" className={styles.secondary} onClick={() => {
      setResult(null);
      setAttempt((value) => value + 1);
    }}>Retry</button></p>;
  return <>
    <p>Submission {result.record.status} · Reviewed {dateLabel(result.record.reviewedAt)}</p>
    {fileError && <p role="alert">{fileError}</p>}
    {!result.record.checklist.length && <p>No individual review decisions were saved.</p>}
    <ul className={styles.list}>
      {result.record.checklist.map((item, index) => <li className={styles.item} key={item.id ?? index}>
        <strong>{item.name}</strong>
        <p>{item.status ? `${item.status} · ${dateLabel(item.reviewed_at)}` : 'No decision saved'}</p>
        {item.feedback && <p>{item.feedback}</p>}
        {item.documents.length > 0 && <ul>
          {item.documents.map((document) => <li key={document.id}>{document.available
            ? <button type="button" className={styles.secondary} disabled={downloading !== null}
              onClick={() => download(document)}>{downloading === document.id ? 'Downloading…' : `Download ${document.name || 'file'}`}</button>
            : <span>{document.name || 'Attachment'} · File unavailable</span>}</li>)}
        </ul>}
      </li>)}
    </ul>
  </>;
}

function RecordsDialog({ close, requirements, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState('archived');
  const [selectedYear, setYear] = useState('');
  const [search, setSearch] = useState('');
  const [checked, setChecked] = useState([]);
  const [confirm, setConfirm] = useState(null);
  const [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [selectionChanged, setSelectionChanged] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    getTeacherFinishedRecords(request.signal).then(
      (records) => { if (!request.signal.aborted) setData(records); },
      (failure) => { if (!request.signal.aborted) setError(failure.message); },
    );
    return () => request.abort();
  }, [attempt]);

  const years = [...new Set([...(data?.finished || []), ...(data?.archived || [])].map(({ year }) => year))]
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  const year = years.includes(selectedYear) ? selectedYear : years[0];
  const inYear = (data?.[tab] || []).filter((record) => record.year === year);
  const term = search.trim().toLowerCase();
  const records = inYear.filter(({ studentName, studentNumber }) =>
    [studentName, studentNumber].some((value) => String(value ?? '').toLowerCase().includes(term)));
  const eligible = inYear.filter(({ archivable }) => archivable);
  const selected = eligible.filter(({ key }) => checked.includes(key));

  function review(action, records) {
    setError('');
    setNotice('');
    setSelectionChanged(false);
    setConfirm({ action, records, year });
  }

  async function save() {
    setError('');
    setBusy(true);
    try {
      await changeTeacherFinishedRecords(confirm.action, confirm.year, confirm.records.map(({ key }) => key));
      setTab(confirm.action === 'archive' ? 'archived' : 'finished');
      setYear(confirm.year);
      setChecked([]);
      setConfirm(null);
      setData(null);
      setAttempt((value) => value + 1);
      setNotice(confirm.action === 'archive' ? 'Finished records archived.' : 'Records restored to Finished records.');
      void onChanged();
    } catch (failure) {
      setError(failure.message);
      setSelectionChanged(failure.status === 409);
    } finally {
      setBusy(false);
    }
  }

  const title = detail ? detail.studentName : confirm ? confirm.action === 'archive'
    ? 'Archive finished record' : 'Restore record' : 'Student records';
  return <DeploymentDialog key={detail ? 'details' : confirm ? 'confirm' : 'list'} title={title} busy={busy} className={styles.dialog}
    cancelLabel={selectionChanged && confirm ? 'Review selection' : detail || confirm ? 'Back' : 'Close'} onClose={() => {
      if (detail) setDetail(null);
      else if (confirm) {
        setConfirm(null);
        setError('');
        setData(null);
        setAttempt((value) => value + 1);
      }
      else close();
    }}
    confirmButton={confirm && <button type="button" className={styles.primary} disabled={busy || selectionChanged} onClick={save}>
      {busy ? 'Saving…' : confirm.action === 'archive' ? 'Confirm archive' : 'Restore record'}
    </button>}>
    {notice && !detail && !confirm && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}{' '}
      {!confirm && <button type="button" className={styles.secondary} onClick={() => {
        setError('');
        setAttempt((value) => value + 1);
      }}>Retry</button>}</p>}
    {detail ? <FinishedRecordDetails recordKey={detail.key} /> : confirm ? <>
      <p>School year {confirm.year}</p>
      <ul className={styles.list}>
        {confirm.records.map(({ key, studentName, studentNumber }) =>
          <li className={styles.item} key={key}>{studentName} · {studentNumber}</li>)}
      </ul>
    </> : <>
      <div className={styles.actions} aria-label="Record views">
        {[['finished', 'Finished records'], ['archived', 'Archived records']].map(([value, label]) =>
          <button key={value} type="button" aria-pressed={tab === value}
            className={tab === value ? styles.primary : styles.secondary}
            onClick={() => { setTab(value); setChecked([]); setNotice(''); }}>{label}</button>)}
      </div>
      {!data && !error && <p role="status">Loading records…</p>}
      {years.length > 0 && <div className={styles.filters}>
        <label className={styles.filterField}>School year<select value={year} onChange={(event) => {
          setYear(event.target.value);
          setChecked([]);
        }}>{years.map((value) => <option key={value}>{value}</option>)}</select></label>
        <label className={styles.filterField}>Search students<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      </div>}
      {tab === 'finished' && eligible.length > 0 && <div className={styles.actions}>
        <button type="button" className={styles.secondary} disabled={!selected.length}
          onClick={() => review('archive', selected)}>Archive selected{selected.length ? ` (${selected.length})` : ''}</button>
        <button type="button" className={styles.primary}
          onClick={() => review('archive', eligible)}>Archive all eligible ({eligible.length})</button>
      </div>}
      {data && !records.length && <p>{term ? 'No records match your search.' :
        tab === 'finished' ? 'No finished records to archive for this school year.' : 'No archived records for this school year.'}</p>}
      <ul className={styles.list}>
        {records.map((record) => {
          const selectable = tab === 'finished' && record.archivable;
          const isSelected = checked.includes(record.key);
          return <li className={`${styles.item} ${styles.record}`} data-selected={isSelected} key={record.key}>
            {selectable && <label className={styles.selectRecord}>
              <input type="checkbox" aria-label={`Select ${record.studentName}`} checked={isSelected} onChange={(event) =>
                setChecked((current) => event.target.checked ? [...current, record.key] : current.filter((key) => key !== record.key))} />
            </label>}
            <div className={styles.recordDetails}>
              <div className={styles.recordHeading}>
                <strong>{record.studentName}</strong>
                <span className={styles.completeStatus}>Immersion complete</span>
              </div>
              <p>{record.studentNumber} · {record.year}</p>
              <p>{requirements ? `Submitted ${dateLabel(record.submittedAt)}` : `Original upload ${dateLabel(record.uploadedAt)}`}
                {' · '}{requirements ? 'Requirements reviewed' : 'Requirements approved'} {dateLabel(record.reviewedAt)}</p>
              {record.archivedAt && <p>Archived {dateLabel(record.archivedAt)}</p>}
              {record.retired && <p>This historical record is available for review.</p>}
            </div>
            <div className={styles.recordActions}>
              {requirements && record.saved && <button type="button" className={styles.secondary}
                onClick={() => setDetail(record)}>View checklist</button>}
              {selectable && <button type="button" className={styles.secondary}
                onClick={() => review('archive', [record])}><Archive size={15} aria-hidden="true" /> Archive finished record</button>}
              {tab === 'archived' && <button type="button" className={styles.secondary} disabled={record.retired}
                onClick={() => review('restore', [record])}>Restore record</button>}
            </div>
          </li>;
        })}
      </ul>
    </>}
  </DeploymentDialog>;
}

export default function FinishedStudentRecords({ requirements = false, onChanged }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={styles.trigger} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Archive size={17} aria-hidden="true" /> Archived Records
    </button>
    {open && <RecordsDialog close={() => setOpen(false)} requirements={requirements} onChanged={onChanged} />}
  </>;
}
