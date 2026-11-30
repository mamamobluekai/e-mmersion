import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { getMakeupWorkdays, scheduleMakeupWorkdays } from '../../api/attendanceApi';
import styles from './PartnerDeployments.module.css';

export default function MakeupWorkdays({ role, institutionId, scope }) {
  const { token } = useAuth();
  const canSchedule = role === 'supervisor';
  const [batchId, setBatchId] = useState('');
  const [studentId, setStudentId] = useState('');
  const [dates, setDates] = useState(['']);
  const [result, setResult] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    getMakeupWorkdays(token, batchId, controller.signal, institutionId).then(
      (data) => { if (!controller.signal.aborted) setResult({ batchId, data, batches: data.batches }); },
      (err) => {
        if (!controller.signal.aborted) setResult((previous) => ({ batchId, batches: previous?.batches,
          error: err.response?.data?.error || err.message }));
      },
    );
    return () => controller.abort();
  }, [token, batchId, refresh, institutionId]);

  const data = result?.batchId === batchId ? result.data : null;
  const batches = (result?.batches || []).filter(({ id }) => !scope || scope.batchIds.has(id));
  const batch = data?.batches.find(({ id }) => String(id) === batchId);
  const student = data?.students.find(({ id }) => String(id) === studentId);
  const workdays = (data?.workdays || []).filter(({ teacher_batch_id }) => !scope || scope.batchIds.has(teacher_batch_id));

  async function save(operation, success) {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await operation();
      setMessage(success);
      setRefresh((value) => value + 1);
      setStudentId('');
      setDates(['']);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  }

  const deploymentPicker = <label>Deployment<select value={batchId} disabled={busy || !batches.length} onChange={(event) => {
    setBatchId(event.target.value);
    setStudentId('');
    setDates(['']);
    setError('');
    setMessage('');
  }}>
    <option value="">Choose a deployment</option>
    {batches.map((item) => <option key={item.id} value={item.id}>{item.partner_name} · {item.reference}</option>)}
  </select></label>;

  return <div className={styles.page}>
    <header className={`${styles.header} ${styles.makeupHeader}`}>
      <div>
        <h1>Make-up Workdays</h1>
        <p>{canSchedule ? 'Choose make-up dates for students with hours left to make up.' :
          'Track missing hours and the make-up dates set by the partner supervisor.'}</p>
      </div>
      {deploymentPicker}
    </header>

    {error && <p role="alert" className={styles.error}>{error}</p>}
    {message && <p role="status" className={styles.notice}>{message}</p>}
    {result?.batchId === batchId && result.error && <div className={styles.notice} role="alert">
      {result.error} <button type="button" className={styles.secondary} onClick={() => setRefresh((value) => value + 1)}>Retry</button>
    </div>}

    {batch && <section className={styles.panel}>
      {batch?.end_date && <p>Original deployment ends {batch.end_date}.</p>}
      {data && batch && !data.students.length && <p>No students in this deployment have missed attendance hours still needing dates.</p>}
      {data && batch && data.students.length > 0 && !canSchedule && <>
        <h2>Students needing make-up dates</h2>
        <ul className={styles.roster}>
          {data.students.map((item) => <li key={item.id}>
            <strong>{item.name}</strong>
            <span>{item.unscheduled_hours} h to make up</span>
          </li>)}
        </ul>
      </>}
      {canSchedule && data && batch && data.students.length > 0 && <form className={styles.form} onSubmit={(event) => {
        event.preventDefault();
        if (!student) return;
        const reason = new FormData(event.currentTarget).get('reason');
        save(() => scheduleMakeupWorkdays(token, { teacher_batch_id: batchId, student_id: studentId, workdays: dates, reason }),
          'Workdays added to the student’s schedule.');
      }}>
        <label>Student needing make-up<select value={student ? studentId : ''} onChange={(event) => {
          setStudentId(event.target.value);
          setDates(['']);
        }} required>
          <option value="">Choose a student with missed hours</option>
          {data.students.map((item) => <option key={item.id} value={item.id}>
            {item.name} · {item.unscheduled_hours} h to make up
          </option>)}
        </select></label>

        {student && <p>{student.credited_hours} of {student.required_hours} hours credited · {student.unscheduled_hours} hours still need workdays.</p>}
        {student?.max_days > 0 && <>
          <div className={styles.formGrid}>
            {dates.map((date, index) => <label key={index}>Make-up date {index + 1}
              <input type="date" value={date} min={batch.first_makeup_date} required onChange={(event) => setDates((current) =>
                current.map((value, position) => position === index ? event.target.value : value))} />
            </label>)}
          </div>
          <div className={styles.actions}>
            {dates.length < student.max_days && <button type="button" className={styles.secondary} disabled={busy}
              onClick={() => setDates((current) => [...current, ''])}>Add another date</button>}
            {dates.length > 1 && <button type="button" className={styles.secondary} disabled={busy}
              onClick={() => setDates((current) => current.slice(0, -1))}>Remove last date</button>}
          </div>
          <label>Reason<textarea name="reason" placeholder="For example, a missed workday" required maxLength={2000} /></label>
          <div className={styles.actions}><button className={styles.primary} disabled={busy}>Add make-up workdays</button></div>
        </>}
      </form>}
    </section>}

    {!data && !(result?.batchId === batchId && result.error) && <p role="status">Loading make-up workdays…</p>}
    {data && !batches.length && <p className={styles.notice}>No deployments are assigned to you.</p>}
    {data && batches.length > 0 && <section className={styles.panel}>
      <h2>Scheduled make-up workdays</h2>
      {!workdays.length && <p>No make-up workdays have been scheduled.</p>}
      {workdays.map((entry) => <article className={`${styles.panel} ${styles.form}`} key={entry.id}>
        <strong>{entry.student_name} · {entry.partner_name}</strong>
        <p>{entry.workdays.join(', ')}</p>
        <p>{entry.reason}</p>
      </article>)}
    </section>}
  </div>;
}
