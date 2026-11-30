import { useEffect, useState } from 'react';
import { ArrowRight, ArrowRightLeft, Building2, ClipboardCheck, MapPin, Search, UsersRound } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { getSupervisorPartnerInstitutions, getSupervisorPartnerInstitutionStudents } from '../../../api/supervisorApi';
import Feedback from '../../../components/Feedback';
import StudentDetailModal from '../../../components/shared/StudentDetailModal';
import { getStudentName } from '../../../components/shared/studentFields';
import { DeploymentDialog, SupervisorApprovedDeployments } from '../PartnerDeployments';
import PlacementTransfers from '../PlacementTransfers';
import InstitutionCover from '../../../components/shared/InstitutionCover';
import InstitutionCoverEditor from './InstitutionCoverEditor';
import styles from './SupervisorPartnerInstitutions.module.css';

const views = [
  { id: 'institutions', label: 'Institutions', Icon: Building2 },
  { id: 'deployments', label: 'Approved deployments', Icon: ClipboardCheck },
  { id: 'reassignments', label: 'Reassignments', Icon: ArrowRightLeft },
];

function InstitutionRoster({ institution, onClose, batchIds }) {
  const [roster, setStudents] = useState(null);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const students = roster && [...new Map(roster.filter(({ batch_id }) => !batchIds || batchIds.has(batch_id))
    .map((student) => [student.student_id, student])).values()];

  useEffect(() => {
    const controller = new AbortController();
    getSupervisorPartnerInstitutionStudents(institution.id, controller.signal)
      .then(({ students: roster }) => { if (!controller.signal.aborted) setStudents(roster || []); })
      .catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [institution.id, attempt]);

  if (selected) {
    return <StudentDetailModal student={selected} batch={institution} onClose={() => setSelected(null)} />;
  }

  return <DeploymentDialog title={institution.name} onClose={onClose}>
    {error ? <>
      <Feedback>{error}</Feedback>
      <button type="button" className={styles.secondary} onClick={() => {
        setError('');
        setAttempt((value) => value + 1);
      }}>Try again</button>
    </> : students === null ? <p role="status">Loading student roster…</p> : students.length ? <>
      <p className={styles.rosterCaption}>{students.length} assigned {students.length === 1 ? 'student' : 'students'}</p>
      <ul className={styles.studentList}>
        {students.map((student) => {
          const name = getStudentName(student);
          const status = student.requirements_status || 'Pending';
          return <li key={student.student_id}>
            <button type="button" className={styles.studentRow} onClick={() => setSelected(student)}>
              <span className={styles.studentAvatar} aria-hidden="true">
                {student.photo_url ? <img src={student.photo_url} alt="" /> : name.charAt(0)}
              </span>
              <span className={styles.studentIdentity}>
                <strong>{name}</strong>
                <small>{[student.student_number, student.track_strand].filter(Boolean).join(' · ')}</small>
              </span>
              <span className={styles.progressBadge} data-status={status.toLowerCase()}>{status}</span>
              <ArrowRight className={styles.studentArrow} size={16} aria-hidden="true" />
            </button>
          </li>;
        })}
      </ul>
    </> : <p>No students are currently assigned to this institution.</p>}
  </DeploymentDialog>;
}

export default function SupervisorPartnerInstitutions({ scope }) {
  const [params, setParams] = useSearchParams();
  const [institutions, setInstitutions] = useState(null);
  const [rosterInstitution, setRosterInstitution] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [term, setTerm] = useState('');
  const requestedView = params.get('view');
  const view = params.has('request') ? 'deployments' :
    views.some(({ id }) => id === requestedView) ? requestedView : 'institutions';

  useEffect(() => {
    const controller = new AbortController();
    getSupervisorPartnerInstitutions(controller.signal)
      .then(({ institutions: rows }) => { if (!controller.signal.aborted) setInstitutions(rows || []); })
      .catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [attempt]);

  const search = term.trim().toLowerCase();
  const filtered = institutions?.filter((item) => (!scope || scope.institutionIds.has(item.id)) &&
    [item.name, item.industry, item.address].some((value) => value?.toLowerCase().includes(search)));
  const selectedPartner = institutions?.find(({ id }) => String(id) === params.get('partner'));

  function switchView(next, partner) {
    const nextParams = new URLSearchParams();
    if (next !== 'institutions') nextParams.set('view', next);
    if (partner) nextParams.set('partner', partner);
    if (partner) setTerm('');
    setParams(nextParams, { preventScrollReset: true });
  }

  return <div className={styles.page}>
    <header className={styles.header}>
      <div className={styles.headerContent}>
        <span className={styles.headerIcon}><Building2 size={25} aria-hidden="true" /></span>
        <div>
          <h1>Partner Institutions</h1>
          <p>View student rosters, manage approved deployments, and review placement transfers.</p>
        </div>
      </div>
    </header>

    <div className={styles.toolbar}>
      <nav className={styles.views} aria-label="Partner institution sections">
        {views.map(({ id, label, Icon }) => <button key={id} type="button" onClick={() => switchView(id)}
          aria-current={view === id ? 'page' : undefined}>
          <Icon size={16} aria-hidden="true" /><span>{label}</span>
        </button>)}
      </nav>
      {view !== 'reassignments' && <label className={styles.search}>
        <Search size={17} aria-hidden="true" />
        <input type="search" aria-label={view === 'deployments' ? 'Search deployments' : 'Search institutions'}
          placeholder={view === 'deployments' ? 'Search deployments' : 'Search institutions'}
          value={term} onChange={(event) => setTerm(event.target.value)} />
      </label>}
    </div>

    {view === 'institutions' && <section aria-label="Institutions">
      {error ? <div className={styles.state}>
        <Feedback>{error}</Feedback>
        <button type="button" className={styles.secondary} onClick={() => {
          setError('');
          setAttempt((value) => value + 1);
        }}>Try again</button>
      </div> : institutions === null ? <p className={styles.state} role="status">Loading partner institutions…</p> :
        filtered.length ? <div className={styles.grid}>
          {filtered.map((institution) => {
            const count = scope ? scope.deployments.filter(({ partner_institution_id }) => partner_institution_id === institution.id).length
              : Number(institution.batch_count);
            return <article key={institution.id} className={styles.card}>
              {institution.can_edit_cover ? <InstitutionCoverEditor institution={institution} />
                : <InstitutionCover url={institution.cover_photo_url} />}
              <div className={styles.cardHeading}>
                <span className={styles.cardIcon}><Building2 size={20} aria-hidden="true" /></span>
                <div>
                  <h2>{institution.name}</h2>
                  {institution.industry && <p>{institution.industry}</p>}
                </div>
              </div>
              {institution.address && <p className={styles.address}><MapPin size={15} aria-hidden="true" />{institution.address}</p>}
              <div className={styles.cardActions}>
                <button type="button" className={styles.primary} onClick={() => setRosterInstitution(institution)} aria-haspopup="dialog">
                  <UsersRound size={16} aria-hidden="true" /> View students
                </button>
                <button type="button" className={styles.secondary} onClick={() => switchView('deployments', institution.id)}>
                  {count} {count === 1 ? 'deployment' : 'deployments'} <ArrowRight size={15} aria-hidden="true" />
                </button>
              </div>
            </article>;
          })}
        </div> : <p className={styles.state}>{search ? 'No institutions match your search.' : 'No partner institutions are assigned to you yet.'}</p>}
    </section>}

    {view === 'deployments' && <div className={styles.deploymentSection}>
      {params.has('partner') && <div className={styles.filter}>
        <span>{selectedPartner?.name || 'Selected institution'}</span>
        <button type="button" className={styles.secondary} onClick={() => switchView('deployments')}>Clear institution filter</button>
      </div>}
      <SupervisorApprovedDeployments search={term} requestIds={scope?.requestIds} />
    </div>}

    {view === 'reassignments' && <PlacementTransfers role="supervisor" deploymentIds={scope?.requestIds} showEmpty />}

    {rosterInstitution && <InstitutionRoster key={rosterInstitution.id} institution={rosterInstitution} batchIds={scope?.batchIds}
      onClose={() => setRosterInstitution(null)} />}
  </div>;
}
