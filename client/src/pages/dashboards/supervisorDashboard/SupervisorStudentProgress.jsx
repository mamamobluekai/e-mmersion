import { useEffect, useState } from 'react';
import { Loader2, Users } from 'lucide-react';
import { exportSupervisorStudentProgress, getSupervisorBatches, getSupervisorBatchProgress, getSupervisorStudentProgress } from '../../../api/supervisorApi';
import ExportButton from '../../../components/CoordinatorExportButton';
import { DeploymentDialog } from '../PartnerDeployments';
import styles from './SupervisorStudentProgress.module.css';

const fullName = (student) =>
  [student.first_name, student.middle_name, student.last_name, student.suffix].filter(Boolean).join(' ') || 'Unnamed student';
const dateFormat = new Intl.DateTimeFormat('en-PH', { timeZone: 'UTC', dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', timeStyle: 'short' });
const hoursFormat = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 2 });

function hoursLabel({ credited, required }) {
  return required ? `${hoursFormat.format(credited)} of ${hoursFormat.format(required)} hours credited`
    : `${hoursFormat.format(credited)} hours credited`;
}

function Loading({ children }) {
  return <p className={styles.loading} role="status"><Loader2 size={17} className={styles.spin} aria-hidden="true" />{children}</p>;
}

function StudentDetail({ student, batch, onClose }) {
  const [result, setResult] = useState(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getSupervisorStudentProgress(student.student_id, batch.batch_id, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setResult({ data }); })
      .catch((error) => { if (!controller.signal.aborted) setResult({ error: error.message }); });
    return () => controller.abort();
  }, [student.student_id, batch.batch_id, retry]);

  const detail = result?.data?.student;
  return (
    <DeploymentDialog title={fullName(student)} onClose={onClose} className={styles.detailDialog}>
      <p className={styles.noteText}>{[batch.batch_label, batch.partner_name, student.student_number, student.transferred && 'Transferred'].filter(Boolean).join(' · ')}</p>
      {!result && <Loading>Loading progress…</Loading>}
      {result?.error && <div className={styles.errorAlert} role="alert">
        {result.error} <button className={styles.secondaryButton} type="button" onClick={() => { setResult(null); setRetry(retry + 1); }}>Retry</button>
      </div>}
      {detail && <>
        <div className={styles.section}>
          <h3 className={styles.detailHeading}>Immersion hours</h3>
          <p><strong>{hoursLabel(detail.hours)}</strong>{detail.transferred && ' through this placement'}</p>
          <p className={styles.noteText}>{hoursFormat.format(detail.hours.local)} hours at this placement
            {detail.hours.required > 0 && !detail.transferred && ` · ${hoursFormat.format(detail.hours.remaining)} hours remaining`}
            {!detail.hours.required && ' · Hour requirement unavailable'}</p>
        </div>
        <div className={styles.section}>
          <h3 className={styles.detailHeading}>Requirements</h3>
          <p className={styles.noteText}>{detail.requirements.displayStatus}
            {detail.requirements.total > 0 && ` · ${detail.requirements.approved} of ${detail.requirements.total} approved`}</p>
          {detail.requirements.checklist?.length > 0 && <ul className={styles.reqList}>
            {detail.requirements.checklist.map((item) => <li className={styles.reqRow} key={item.id}>
              <span className={styles.reqName}>{item.name}</span>
              <span className={styles.miniBadge}>{item.status === 'APPROVED' ? 'Approved' : item.status}</span>
            </li>)}
          </ul>}
        </div>
        <div className={styles.section}>
          <h3 className={styles.detailHeading}>Workday records</h3>
          <p className={styles.noteText}>{detail.attendance.completed} attendance days completed
            {detail.documentation.total > 0 && ` · ${detail.documentation.completed} of ${detail.documentation.total} journals reviewed`}</p>
          {detail.days.length === 0 ? <p className={styles.noteText}>No workdays for this placement.</p> : (
            <ul className={styles.dayList}>
              {detail.days.map((day) => <li className={styles.dayRow} key={day.date}>
                <strong>{dateFormat.format(new Date(`${day.date}T00:00:00Z`))}{day.makeup && ' · Make-up'}</strong>
                <span><strong>{day.attendance}</strong>
                  {day.time_in && ` · In ${timeFormat.format(new Date(day.time_in))}`}
                  {day.time_out && ` · Out ${timeFormat.format(new Date(day.time_out))}`}
                </span>
                <span>Journal · {day.documentation}{day.score != null && ` · Score ${day.score}`}</span>
              </li>)}
            </ul>
          )}
        </div>
      </>}
    </DeploymentDialog>
  );
}

export default function SupervisorStudentProgress() {
  const [deployments, setDeployments] = useState(null);
  const [deploymentRetry, setDeploymentRetry] = useState(0);
  const [batchId, setBatchId] = useState('');
  const [roster, setRoster] = useState(null);
  const [rosterRetry, setRosterRetry] = useState(0);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    getSupervisorBatches({ includeStudents: false, signal: controller.signal })
      .then(({ batches }) => {
        if (controller.signal.aborted) return;
        setDeployments({ batches });
        setBatchId(batches.length ? String(batches[0].request_id) : '');
      })
      .catch((error) => { if (!controller.signal.aborted) setDeployments({ error: error.message }); });
    return () => controller.abort();
  }, [deploymentRetry]);

  useEffect(() => {
    if (!batchId) return;
    const controller = new AbortController();
    getSupervisorBatchProgress(batchId, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setRoster({ data }); })
      .catch((error) => { if (!controller.signal.aborted) setRoster({ error: error.message }); });
    return () => controller.abort();
  }, [batchId, rosterRetry]);

  const students = roster?.data?.students ?? [];
  const query = search.trim().toLowerCase();
  const visible = students.filter((student) =>
    fullName(student).toLowerCase().includes(query) || String(student.student_number ?? '').includes(query));
  const error = deployments?.error || roster?.error;

  return (
    <section className={styles.wrapper} aria-labelledby="supervisor-student-progress-title">
      <header className={styles.sectionHeader}>
        <div>
          <h1 id="supervisor-student-progress-title">Student Progress</h1>
          <p>Review immersion hours, requirements, and journals by deployment.</p>
        </div>
        <div className={styles.headerActions}>
          <ExportButton disabled={students.length === 0} onExport={(format) => exportSupervisorStudentProgress(format, batchId)}
            message="Export progress for the selected deployment." />
        </div>
      </header>

      {deployments?.batches?.length > 0 && <div className={styles.filters}>
        <label>Deployment
          <select value={batchId} onChange={(event) => {
            setRoster(null);
            setActive(null);
            setSearch('');
            setBatchId(event.target.value);
          }}>
            {deployments.batches.map((batch) => <option key={batch.request_id} value={batch.request_id}>{batch.batch_label}</option>)}
          </select>
        </label>
        <label>Find a student
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name or student number" />
        </label>
      </div>}

      {error ? <div className={styles.errorAlert} role="alert">
        {error} <button type="button" className={styles.secondaryButton} onClick={() => {
          if (deployments?.error) {
            setDeployments(null);
            setDeploymentRetry(deploymentRetry + 1);
          } else {
            setRoster(null);
            setRosterRetry(rosterRetry + 1);
          }
        }}>Retry</button>
      </div> : !deployments || (batchId && !roster) ? <Loading>Loading student progress…</Loading>
        : visible.length === 0 ? <div className={styles.empty}>
          <Users size={30} aria-hidden="true" />
          <h3>{query ? 'No students match your search' : batchId ? 'No students in this deployment' : 'No deployments assigned yet'}</h3>
        </div> : <div className={styles.studentGrid}>
          {visible.map((student) => <button key={student.student_id} type="button" className={styles.studentCard} aria-haspopup="dialog"
            onClick={() => setActive(student)}>
            <span className={styles.cardNameCol}>
              <strong className={styles.studentName}>{fullName(student)}</strong>
              <span>{hoursLabel(student.hours)}</span>
              {student.transferred && <span className={styles.noteText}>Transferred</span>}
            </span>
          </button>)}
        </div>}

      {active && <StudentDetail student={active} batch={roster.data.batch} onClose={() => setActive(null)} />}
    </section>
  );
}
