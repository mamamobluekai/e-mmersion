import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, CalendarDays, ChevronLeft, ChevronRight, Mail, MapPin, Phone, UsersRound } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { usePartnerInstitution } from '../../../hooks/usePartnerInstitution';
import { getTeacherPartnerInstitution } from '../../../api/teacherApi';
import { getStudentName } from '../../../components/shared/studentFields';
import InstitutionCover from '../../../components/shared/InstitutionCover';
import styles from './TeacherPartnerInstitutions.module.css';

const activityDate = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' });
const calendarMonth = new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const calendarDate = new Intl.DateTimeFormat('en-PH', { dateStyle: 'long', timeZone: 'UTC' });
const attendanceTime = new Intl.DateTimeFormat('en-PH', { timeStyle: 'short', timeZone: 'UTC' });
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function Retry({ message, onRetry }) {
  return <div className={styles.state} role="alert">
    <p>{message}</p>
    <button type="button" onClick={onRetry}>Retry</button>
  </div>;
}

function SupervisorContact({ supervisor, deployments }) {
  const phoneNumber = supervisor.phone?.replace(/[ ()-]/g, '');
  const canCall = /^\+?\d{5,}$/.test(phoneNumber ?? '');

  return <li className={styles.contact}>
    <h3>{supervisor.name || 'Supervisor name unavailable'}</h3>
    {(supervisor.designation || supervisor.department) && <p>{[supervisor.designation, supervisor.department].filter(Boolean).join(' · ')}</p>}
    <p className={styles.contactDeployments}>{deployments.map(({ batch_label }) => batch_label).join(', ')}</p>
    <div className={styles.contactLinks}>
      {supervisor.email && <a href={`mailto:${encodeURIComponent(supervisor.email).replace('%40', '@')}`}><Mail size={15} aria-hidden="true" />{supervisor.email}</a>}
      {supervisor.phone && (canCall ? <a href={`tel:${phoneNumber}`}><Phone size={15} aria-hidden="true" />{supervisor.phone}</a>
        : <span><Phone size={15} aria-hidden="true" />{supervisor.phone}</span>)}
      {!supervisor.email && !supervisor.phone && <span>No contact details on file.</span>}
    </div>
  </li>;
}

function WorkdayCalendar({ deployments, today }) {
  const scheduled = new Set(deployments.flatMap((deployment) => deployment.regular_workdays ?? []));
  const makeup = new Set(deployments.flatMap((deployment) => deployment.makeup_workdays ?? []));
  const workdays = [...scheduled, ...makeup].sort();
  const firstDate = workdays.find((day) => day >= today) ?? workdays.at(-1) ?? today;
  const [monthIndex, setMonthIndex] = useState(() => Number(firstDate.slice(0, 4)) * 12 + Number(firstDate.slice(5, 7)) - 1);
  const year = Math.floor(monthIndex / 12);
  const month = monthIndex % 12;
  const firstDay = new Date(Date.UTC(year, month, 1));
  const offset = firstDay.getUTCDay();
  const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

  if (!workdays.length) return <p>No workdays are scheduled for this selection.</p>;

  return <>
    <div className={styles.calendarToolbar}>
      <button type="button" aria-label="Previous month" onClick={() => setMonthIndex(monthIndex - 1)}><ChevronLeft size={17} aria-hidden="true" /></button>
      <strong aria-live="polite">{calendarMonth.format(firstDay)}</strong>
      <button type="button" aria-label="Next month" onClick={() => setMonthIndex(monthIndex + 1)}><ChevronRight size={17} aria-hidden="true" /></button>
    </div>
    <div className={styles.calendarGrid}>
      {weekdays.map((day) => <span className={styles.weekday} key={day}>{day}</span>)}
      {Array.from({ length: offset }, (_, index) => <span key={`blank-${index}`} aria-hidden="true" />)}
      {Array.from({ length }, (_, index) => {
        const day = index + 1;
        const value = new Date(Date.UTC(year, month, day));
        const iso = value.toISOString().slice(0, 10);
        const regular = scheduled.has(iso);
        const extra = makeup.has(iso);
        const label = [regular && 'Scheduled workday', extra && 'Make-up workday'].filter(Boolean).join(' and ');
        return <time key={iso} dateTime={iso} className={styles.calendarDay}
          data-workday={regular && extra ? 'both' : extra ? 'makeup' : regular ? 'regular' : undefined}
          aria-current={iso === today ? 'date' : undefined}
          aria-label={[calendarDate.format(value), label].filter(Boolean).join(', ')} title={label || undefined}>
          {day}
        </time>;
      })}
    </div>
    <ul className={styles.legend} aria-label="Calendar legend">
      <li><span data-workday="regular" aria-hidden="true" />Scheduled workday</li>
      <li><span data-workday="makeup" aria-hidden="true" />Make-up workday</li>
      <li><span data-workday="both" aria-hidden="true" />Both</li>
    </ul>
  </>;
}

function attendanceRange(open, close) {
  const start = Date.parse(`2000-01-01T${open?.slice(0, 5)}:00Z`);
  const end = Date.parse(`2000-01-01T${close?.slice(0, 5)}:00Z`);
  return Number.isFinite(start) && Number.isFinite(end)
    ? `${attendanceTime.format(start)} – ${attendanceTime.format(end)}` : 'Not set';
}

function AttendanceWindows({ deployments }) {
  return <div className={styles.attendanceWindows}>
    <h3>Attendance windows <span>(Philippine time)</span></h3>
    {deployments.map(({ batch_id, batch_label, attendance_windows: windows }) => (
      <div key={batch_id} className={styles.attendanceWindow}>
        {deployments.length > 1 && <strong>{batch_label}</strong>}
        <dl>
          <div><dt>Time in</dt><dd>{attendanceRange(windows?.time_in_open, windows?.time_in_close)}</dd></div>
          <div><dt>Time out</dt><dd>{attendanceRange(windows?.time_out_open, windows?.time_out_close)}</dd></div>
        </dl>
      </div>
    ))}
  </div>;
}

function InstitutionDetails({ data }) {
  const { institution, supervisors, deployments, students, today, supervisor_history: history = [] } = data;
  const [batchId, setBatchId] = useState('');
  const recordFilters = new URLSearchParams({ institution: institution.id });
  if (batchId) recordFilters.set('batch', batchId);
  const selectedDeployments = batchId ? deployments.filter(({ batch_id }) => String(batch_id) === batchId) : deployments;
  const selectedStudents = batchId ? students.filter(({ batch_id }) => String(batch_id) === batchId) : students;
  const uniqueStudents = [...new Map(selectedStudents.map((student) => [student.student_id, student])).values()];
  return <div className={styles.infoGrid}>
    <section className={styles.card} aria-labelledby="teacher-institution-heading">
      <InstitutionCover url={institution.cover_photo_url} />
      <div className={styles.cardHeading}>
        <Building2 size={22} aria-hidden="true" />
        <div>
          <h2 id="teacher-institution-heading">{institution.name}</h2>
          {institution.industry && <p>{institution.industry}</p>}
        </div>
      </div>
      {!institution.is_active && <p className={styles.notice}>This institution is inactive.</p>}
      <p className={styles.address}><MapPin size={17} aria-hidden="true" />{institution.address?.trim() || 'Address unavailable'}</p>
      {institution.description?.trim() && <p className={styles.description}>{institution.description}</p>}
    </section>
    <section className={styles.card} aria-labelledby="teacher-supervisors-heading">
      <div className={styles.cardHeading}>
        <UsersRound size={22} aria-hidden="true" />
        <h2 id="teacher-supervisors-heading">{supervisors.length > 1 ? 'Workplace supervisors' : 'Workplace supervisor'}</h2>
      </div>
      {supervisors.length > 0 ? <ul className={styles.contacts}>
        {supervisors.map((supervisor) => <SupervisorContact key={supervisor.id} supervisor={supervisor}
          deployments={deployments.filter(({ supervisor_id }) => supervisor.id === supervisor_id)} />)}
      </ul> : <p>Supervisor details are unavailable for these deployments.</p>}
      <details className={styles.handover}>
        <summary>Institution supervisor handover history</summary>
        {history.length ? <ol className={styles.history}>
          {history.map((entry) => <li key={entry.id}>
            <strong>{entry.name}</strong>
            <p>{activityDate.format(new Date(entry.started_at))}{entry.ended_at
              ? ` to ${activityDate.format(new Date(entry.ended_at))}` : ' · Current directory supervisor'}</p>
          </li>)}
        </ol> : <p>No directory assignments recorded.</p>}
      </details>
    </section>
    <section className={styles.card} aria-labelledby="teacher-workdays-heading">
      <div className={styles.cardHeading}>
        <CalendarDays size={22} aria-hidden="true" />
        <h2 id="teacher-workdays-heading" className={styles.linkHeading}>
          <Link to={`/dashboard/teacher/attendance?${recordFilters}`}>
            Work Immersion Calendar <ChevronRight size={16} aria-hidden="true" />
          </Link>
        </h2>
      </div>
      {deployments.length > 1 && <label className={`${styles.selector} ${styles.calendarSelector}`}>
        Deployment
        <select value={batchId} onChange={(event) => setBatchId(event.target.value)}>
          <option value="">All assigned deployments</option>
          {deployments.map((deployment) => <option key={deployment.batch_id} value={deployment.batch_id}>{deployment.batch_label}</option>)}
        </select>
      </label>}
      <AttendanceWindows deployments={selectedDeployments} />
      <WorkdayCalendar key={batchId} deployments={selectedDeployments} today={today} />
    </section>
    <section className={styles.card} aria-labelledby="teacher-assigned-students-heading">
      <div className={styles.cardHeading}>
        <UsersRound size={22} aria-hidden="true" />
        <h2 id="teacher-assigned-students-heading" className={styles.linkHeading}>
          <Link to={`/dashboard/teacher/students?${recordFilters}`}>
            Assigned Students <ChevronRight size={16} aria-hidden="true" />
          </Link>
        </h2>
        <span className={styles.rosterCount} role="status" aria-label={`${uniqueStudents.length} assigned students`}>{uniqueStudents.length}</span>
      </div>
      {uniqueStudents.length ? <ul className={styles.studentNames} aria-label="Assigned student names">
        {uniqueStudents.map((student) => <li key={student.student_id}>{getStudentName(student)}</li>)}
      </ul> : <p>No students are assigned to this selection.</p>}
    </section>
  </div>;
}

function SelectedInstitution({ institutionId, token, placementIds }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    getTeacherPartnerInstitution(institutionId, token, controller.signal, placementIds)
      .then((data) => { if (!controller.signal.aborted) setResult({ data, token }); })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ error: error.response?.data?.error || 'Could not load this partner institution.', token });
      });
    return () => controller.abort();
  }, [institutionId, token, placementIds, attempt]);

  const current = result?.token === token ? result : null;
  if (!current) return <p className={styles.state} role="status">Loading partner institution…</p>;
  if (current.error) return <Retry message={current.error} onRetry={() => { setResult(null); setAttempt((value) => value + 1); }} />;
  return <InstitutionDetails data={current.data} />;
}

export default function TeacherPartnerInstitutions() {
  const { token } = useAuth();
  const { institutions, institution, institutionId, selectInstitution, loading, error, reload } = usePartnerInstitution();

  return <section className={styles.page} aria-labelledby="teacher-partners-title">
    <header className={styles.header}>
      <div>
        <h1 id="teacher-partners-title">Partner Institutions</h1>
        <p>View your partner institution and workplace supervisor contacts.</p>
      </div>
      {institutions.length > 1 && <label className={styles.selector}>
        Partner institution
        <select value={institutionId ?? ''} onChange={(event) => selectInstitution(event.target.value)}>
          {!institutionId && <option value="" disabled>Choose a partner institution</option>}
          {institutions.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
        </select>
      </label>}
    </header>
    {loading ? <p className={styles.state} role="status">Loading assigned partner institutions…</p>
      : error ? <Retry message={error} onRetry={reload} />
      : institutionId ? <SelectedInstitution key={institutionId} institutionId={institutionId} token={token} placementIds={institution.batchIds} />
      : <p className={styles.state}>{institutions.length ? 'Choose a partner institution.' : 'Your assigned partner institutions will appear here once a deployment is approved and published.'}</p>}
  </section>;
}
