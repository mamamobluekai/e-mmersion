import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronRight, Search, Users, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { usePartnerInstitution } from '../../../hooks/usePartnerInstitution';
import { getPartnerInstitutionStudent, getPartnerInstitutionStudents } from '../../../api/teacherApi';
import StudentDetailModal from '../../../components/shared/StudentDetailModal';
import { getStudentInitials, getStudentName, getStudentStrand } from '../../../components/shared/studentFields';
import styles from './TeacherStudents.module.css';

const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' });

function deploymentDates(institution) {
  const start = Date.parse(`${institution?.deployment_start}T00:00:00Z`);
  const end = Date.parse(`${institution?.deployment_end}T00:00:00Z`);
  return Number.isFinite(start) && Number.isFinite(end) && start <= end ? dateFormat.formatRange(start, end) : '';
}

function Loading({ children }) {
  return <p className={styles.loading} role="status"><span className={styles.spinner} aria-hidden="true" />{children}</p>;
}

function LoadError({ message, onRetry }) {
  return <div className={styles.errorAlert} role="alert">
    <span>{message}</span>
    <button type="button" onClick={onRetry}>Retry</button>
  </div>;
}

function StudentProfile({ summary, institutionId, token, onClose }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const batchId = summary.placement.batch_id;
  const studentId = summary.student_id;

  useEffect(() => {
    const controller = new AbortController();
    getPartnerInstitutionStudent(institutionId, batchId, studentId, token, controller.signal)
      .then(({ student }) => { if (!controller.signal.aborted) setResult({ student, token }); })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ error: error.response?.data?.error || 'Could not load student details.', token });
      });
    return () => controller.abort();
  }, [institutionId, batchId, studentId, token, attempt]);

  const profile = result?.token === token ? result : null;
  const student = profile?.student ?? summary;
  const pendingContent = profile?.error
    ? <LoadError message={profile.error} onRetry={() => { setResult(null); setAttempt(attempt + 1); }} />
    : !profile ? <Loading>Loading student details…</Loading> : null;

  return <StudentDetailModal student={student} placement={student.placement} onClose={onClose} pendingContent={pendingContent} />;
}

function InstitutionRoster({ institutionId, token, placementIds }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [params, setParams] = useSearchParams();
  const batchId = params.get('batch') ?? '';
  const [selected, setSelected] = useState(null);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    getPartnerInstitutionStudents(institutionId, token, controller.signal, placementIds)
      .then((data) => { if (!controller.signal.aborted) setResult({ data, token }); })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ error: error.response?.data?.error || 'Could not load the student roster.', token });
      });
    return () => controller.abort();
  }, [institutionId, token, placementIds, attempt]);

  const roster = result?.token === token ? result : null;
  const students = roster?.data?.students ?? [];
  const batches = roster?.data?.batches ?? [];
  const term = query.trim().toLowerCase();
  const filtered = students.filter((student) =>
    (!batchId || String(student.placement.batch_id) === batchId) &&
    [student.student_number, getStudentName(student), student.email, getStudentStrand(student), student.section]
      .some((field) => String(field ?? '').toLowerCase().includes(term)));

  if (roster?.error) return <LoadError message={roster.error} onRetry={() => { setResult(null); setAttempt(attempt + 1); }} />;
  if (!roster) return <Loading>Loading students…</Loading>;

  const studentCount = new Set(students.map(({ student_id }) => student_id)).size;
  const matchCount = new Set(filtered.map(({ student_id }) => student_id)).size;
  const activeStudent = selected && filtered.find((student) =>
    student.student_id === selected.student_id && student.placement.batch_id === selected.placement.batch_id);

  return (
    <section className={styles.card} aria-labelledby="teacher-roster-title">
      <div className={styles.cardHeader}>
        <h2 id="teacher-roster-title">Work Immersion Student List</h2>
        <span className={styles.badge} role="status">
          {matchCount === studentCount ? studentCount : `${matchCount} of ${studentCount}`} {studentCount === 1 ? 'student' : 'students'}
        </span>
      </div>

      <div className={styles.toolbar}>
        <div className={styles.searchBox}>
          <Search size={16} aria-hidden="true" />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder="Name, student number, email, strand or section" aria-label="Search students" />
          {query && <button type="button" className={styles.searchClear} onClick={() => setQuery('')} aria-label="Clear search"><X size={13} /></button>}
        </div>
        {(batches.length > 1 || batchId) && <label className={styles.selector}>
          Deployment
          <select value={batchId} onChange={(event) => {
            setSelected(null);
            const next = new URLSearchParams(params);
            if (event.target.value) next.set('batch', event.target.value);
            else next.delete('batch');
            setParams(next);
          }}>
            {batchId && !batches.some(({ id }) => String(id) === batchId) && <option value={batchId} disabled>Deployment unavailable</option>}
            <option value="">All deployments</option>
            {batches.map((batch) => <option key={batch.id} value={batch.id}>{batch.label}</option>)}
          </select>
        </label>}
      </div>

      {filtered.length === 0 ? (
        <div className={styles.empty}>
          <Users size={30} aria-hidden="true" />
          <h3>{term ? 'No students match your search' : batchId ? 'No students in this deployment' : 'No students at this partner institution'}</h3>
          {term && <p>Try a different name, student number, email, strand or section.</p>}
        </div>
      ) : (
        <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Student roster table">
          <table className={styles.table}>
            <thead>
              <tr><th scope="col">Student</th><th scope="col">Strand / Section</th><th scope="col">Deployment</th><th scope="col">Details</th></tr>
            </thead>
            <tbody>
              {filtered.map((student) => {
                const name = getStudentName(student) || 'Unnamed student';
                return <tr key={`${student.placement.batch_id}-${student.student_id}`} className={styles.studentRow}>
                  <th scope="row">
                    <div className={styles.studentCell}>
                      {student.photo_url ? <img className={styles.studentAvatar} src={student.photo_url} alt="" loading="lazy" />
                        : <span className={styles.studentAvatar} aria-hidden="true">{getStudentInitials(student)}</span>}
                      <div>
                        <strong className={styles.studentName}>{name}</strong>
                        <span className={styles.studentMeta}>{student.student_number || 'No student number'}</span>
                        {student.email && <span className={styles.studentMeta}>{student.email}</span>}
                      </div>
                    </div>
                  </th>
                  <td>{[getStudentStrand(student), student.section].filter(Boolean).join(' · ') || '—'}</td>
                  <td>{student.placement.batch_label}</td>
                  <td>
                    <button type="button" className={styles.studentButton} aria-haspopup="dialog"
                      aria-label={`View details for ${name} in ${student.placement.batch_label}`}
                      onClick={() => setSelected(student)}>
                      <span>View details</span><ChevronRight size={15} aria-hidden="true" />
                    </button>
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      )}
      {activeStudent && <StudentProfile key={`${activeStudent.placement.batch_id}-${activeStudent.student_id}`}
        summary={activeStudent} institutionId={institutionId} token={token} onClose={() => setSelected(null)} />}
    </section>
  );
}

export default function TeacherStudents() {
  const { token } = useAuth();
  const { institutions, institution, institutionId, loading, error, selectInstitution, reload } = usePartnerInstitution();
  const windowLabel = deploymentDates(institution);

  return (
    <section className={styles.page} aria-labelledby="teacher-students-title">
      <header className={styles.pageHeader}>
        <div>
          <h1 id="teacher-students-title">My Students</h1>
          {institution && <p>{institution.name}{windowLabel && ` · ${windowLabel}`}</p>}
        </div>
        {institutions.length > 1 && <label className={styles.selector}>
          Partner institution
          <select value={institutionId ?? ''} onChange={(event) => selectInstitution(event.target.value)}>
            {!institutionId && <option value="" disabled>Choose a partner institution</option>}
            {institutions.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
          </select>
        </label>}
      </header>
      {loading ? <Loading>Loading partner institutions…</Loading>
        : error ? <LoadError message={error} onRetry={reload} />
        : institutionId ? <InstitutionRoster key={institutionId} institutionId={institutionId} token={token} placementIds={institution.batchIds} />
        : <div className={styles.empty}>
          <Users size={30} aria-hidden="true" />
          <h3>{institutions.length ? 'Choose a partner institution' : 'No partner institutions assigned'}</h3>
        </div>}
    </section>
  );
}
