import { useEffect, useMemo, useRef, useState } from 'react';
import { Routes, Route, Navigate, Link, useNavigate } from 'react-router-dom';
import { Building2, CalendarDays, ChevronRight, ClipboardList, ClipboardPenLine, UsersRound } from 'lucide-react';
import { getSupervisorBatchArchive, getSupervisorDashboard, changeSupervisorBatchArchive } from '../../../api/supervisorApi';

import DashboardLayout from '../sharedSidebar/DashboardLayout';
import DashboardTopNav from '../sharedSidebar/DashboardTopNav';
import SupervisorSidebar from './SupervisorSidebar';
import SupervisorBatchArchive from './SupervisorBatchArchive';
import PartnerDeployments from '../PartnerDeployments';
import SupervisorPartnerInstitutions from './SupervisorPartnerInstitutions';
import SupervisorWorkplaceProfile from './SupervisorWorkplaceProfile';
import SupervisorAttendance from './SupervisorAttendance';
import MakeupWorkdays from '../MakeupWorkdays';
import SupervisorReportsConcerns from './SupervisorReportsConcerns';
import SupervisorSchedule from './SupervisorSchedule';
import SupervisorEvaluateStudent from './SupervisorEvaluateStudent';
import SupervisorEvaluation from './SupervisorEvaluation';
import SupervisorStudentFeedback from './SupervisorStudentFeedback';
import SupervisorCertifications from './SupervisorCertifications';
import SupervisorGradeAppeals from './SupervisorGradeAppeals';
import PartnerChat from '../../../components/social/PartnerChat';
import Announcements from '../Announcements/Announcements';
import UserProfileSettings from '../UserProfileSettings';
import ActivityHistory from '../ActivityHistory';


import SupervisorCalendar from './SupervisorCalendar';
import SupervisorStudentProgress from './SupervisorStudentProgress';
import StudentCompletion from '../StudentCompletion';
import SupervisorStudentDocumentation from './SupervisorStudentDocumentation';
import SupervisorReminders from './SupervisorReminders';
import About from '../About';
import aboutStyles from '../About.module.css';
import styles from './SupervisorDashboard.module.css';

const overviewShortcuts = [
  { path: 'deployment-requests', label: 'Deployment Requests', icon: ClipboardList },
  { path: 'attendance', label: 'Student Attendance', icon: CalendarDays },
  { path: 'student-progress', label: 'Student Progress', icon: UsersRound },
  { path: 'evaluate', label: 'Evaluate Student', icon: ClipboardPenLine },
];

function SupervisorDashboard({ user, onLogout }) {
  const navigate = useNavigate();
  const [batchResult, setBatchResult] = useState(null);
  const [selection, setSelection] = useState('');
  const [batchRetry, setBatchRetry] = useState(0);
  const resultVersion = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading) return;
      loading = true;
      const version = resultVersion.current;
      try {
        const { batches } = await getSupervisorBatchArchive(controller.signal);
        if (!controller.signal.aborted && version === resultVersion.current) setBatchResult((previous) =>
          !previous?.error && JSON.stringify(previous?.batches) === JSON.stringify(batches) ? previous : { batches });
      } catch (error) {
        if (!controller.signal.aborted && version === resultVersion.current) {
          setBatchResult((previous) => ({ ...previous, error: error.message }));
        }
      } finally {
        loading = false;
      }
    }
    const refreshVisible = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    const timer = window.setInterval(refreshVisible, 30000);
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [batchRetry]);

  const activeBatches = useMemo(() => (batchResult?.batches || []).filter(({ archivedAt }) => !archivedAt),
    [batchResult?.batches]);
  const batchOptions = activeBatches.map((batch) => {
    const { batch_number, partner_name, request_id } = batch.deployments[0];
    const name = batch_number ? `BATCH ${batch_number}` : batch.label;
    const firstWorkday = batch.deployments.map(({ confirmed_schedule }) => confirmed_schedule?.start)
      .filter(Boolean).sort()[0];
    const year = (firstWorkday || batch.finalDay)?.slice(0, 4);
    return { key: batch.key, label: year ? `${name} - ${year}` : name, school: batch.school || partner_name, request_id };
  });
  const options = batchOptions.map((option) => ({
    key: option.key,
    label: batchOptions.some((other) => other !== option && other.label === option.label)
      ? `${option.label} · ${option.school} · ${option.request_id}`
      : option.label,
  })).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  const selectedBatch = activeBatches.find(({ key }) => key === selection) ?? activeBatches[0];
  const scope = useMemo(() => selectedBatch && ({
    ...selectedBatch,
    batchIds: new Set(selectedBatch.deployments.map(({ request_id }) => request_id)),
    requestIds: new Set(selectedBatch.deployments.map(({ partner_request_id }) => partner_request_id)),
    institutionIds: new Set(selectedBatch.deployments.map(({ partner_institution_id }) => partner_institution_id)),
  }), [selectedBatch]);
  const scopeKey = scope?.key ?? 'unassigned';
  const batchProps = {
    deployments: scope?.deployments ?? [],
    batchError: batchResult?.batches ? '' : batchResult?.error,
    retryBatches: () => setBatchRetry((value) => value + 1),
  };
  const batchPage = (element) => scope ? element : <div className={aboutStyles.page}>
    <p role="status">{!batchResult ? 'Loading batches…' : batchResult.error ? 'Could not load batches.' :
      'Choose an available batch or restore one from Archived Batches.'}</p>
    {batchResult?.batches && <Link to="archived-batches">Archived Batches</Link>}
  </div>;

  async function changeArchive(action, year, keys) {
    const { batches } = await changeSupervisorBatchArchive(action, year, keys);
    resultVersion.current += 1;
    setBatchResult({ batches });
    if (action === 'restore') {
      setSelection(keys[0]);
      navigate('/dashboard/supervisor');
    }
  }

  return (
    <DashboardLayout
      topNav={
        <DashboardTopNav
          user={user}
          onLogout={onLogout}
          title="Supervisor Dashboard"
        />
      }
      sidebar={<SupervisorSidebar options={options} selection={scope?.key || ''} selectBatch={setSelection}
        loading={!batchResult} error={batchResult?.error} retry={batchProps.retryBatches} />}
    >
      <Routes>
        <Route index element={<SupervisorOverview key={scopeKey} user={user} scope={scope} />} />
        <Route path="archived-batches" element={<SupervisorBatchArchive batches={batchResult?.batches}
          initialYear={scope?.year} error={batchProps.batchError} retry={batchProps.retryBatches} changeArchive={changeArchive} />} />
        <Route path="workplace-profile" element={<SupervisorWorkplaceProfile />} />

        <Route
          path="create-deployment-request"
          element={<Navigate to="/dashboard/supervisor/deployment-requests" replace />}
        />
        <Route path="deployment-requests" element={<PartnerDeployments role="supervisor" />} />

        <Route path="partner-institutions" element={batchPage(<SupervisorPartnerInstitutions key={scopeKey} scope={scope} />)} />

        <Route path="attendance" element={batchPage(<SupervisorAttendance key={scopeKey} {...batchProps} />)} />
        <Route path="makeup-workdays" element={batchPage(<MakeupWorkdays key={scopeKey} role="supervisor" scope={scope} />)} />
        <Route path="attendance/makeup" element={<Navigate to="/dashboard/supervisor/makeup-workdays" replace />} />

        <Route path="student-progress" element={batchPage(<SupervisorStudentProgress key={scopeKey} {...batchProps} />)} />
        <Route path="post-immersion/student-completion" element={batchPage(<StudentCompletion key={scopeKey} sidebarFilters={scope?.filters} />)} />

        <Route path="student-documentation" element={batchPage(<SupervisorStudentDocumentation key={scopeKey} scope={scope} />)} />

        <Route path="attendance-schedule" element={batchPage(<SupervisorSchedule key={scopeKey} {...batchProps} />)} />

        <Route path="reports-concerns" element={batchPage(<SupervisorReportsConcerns key={scopeKey} scope={scope} />)} />

        <Route
          path="evaluate"
          element={batchPage(<SupervisorEvaluateStudent key={scopeKey} scope={scope} />)}
        />

        <Route
          path="evaluation"
          element={<SupervisorEvaluation />}
        />
        <Route path="student-feedback" element={batchPage(<SupervisorStudentFeedback key={scopeKey} scope={scope} />)} />

        <Route
          path="certifications"
          element={batchPage(<SupervisorCertifications key={scopeKey} scope={scope} />)}
        />

        <Route
          path="grade-appeals"
          element={batchPage(<SupervisorGradeAppeals key={scopeKey} scope={scope} />)}
        />

        <Route path="announcements" element={<Announcements user={user} />} />

        <Route
          path="group-chat"
          element={<PartnerChat user={user} />}
        />

        <Route
          path="profile"
          element={<UserProfileSettings />}
        />

        <Route path="about" element={<About user={user} />} />
        <Route path="settings/security" element={<UserProfileSettings section="security" />} />
        <Route path="settings/history" element={<ActivityHistory settingsPath="/dashboard/supervisor/profile" />} />

        <Route
          path="*"
          element={<Navigate to="evaluate" replace />}
        />
      </Routes>
    </DashboardLayout>
  );
}

function SupervisorOverview({ user, scope }) {
  const [dashboard, setDashboard] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const filters = scope?.filters;

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading) return;
      loading = true;
      try {
        const result = await getSupervisorDashboard(controller.signal, filters);
        if (controller.signal.aborted) return;
        setDashboard(result);
        setError('');
      } catch (err) {
        if (!controller.signal.aborted) setError(err.message);
      } finally {
        loading = false;
      }
    }
    const refreshVisible = () => { if (document.visibilityState === 'visible') void load(); };
    if (!filters) return undefined;
    void load();
    const timer = window.setInterval(refreshVisible, 30000);
    window.addEventListener('focus', refreshVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshVisible);
    };
  }, [retry, filters]);

  const overview = dashboard?.overview;
  const attendance = overview?.todayAttendance;
  const metrics = overview ? [
    { label: 'Active deployments', value: overview.activeBatches, Icon: Building2, color: styles.maroon },
    { label: 'Students in active placements', value: overview.activeStudents, Icon: UsersRound, color: styles.blue },
    { label: 'Today’s attendance', value: attendance.scheduled ? `${attendance.completed} / ${attendance.scheduled}` : '—',
      detail: attendance.scheduled
        ? `Completed / scheduled${attendance.checkedIn ? ` · ${attendance.checkedIn} still checked in` : ''}`
        : 'No students scheduled today', Icon: CalendarDays, color: styles.green },
  ] : [];

  return (
    <div className={aboutStyles.page}>

      <div className={styles.pageHeader}>
        <div>

          <h1>
            Welcome back,
            <span>
              {' '}
              {getUserName(user)}
            </span>
          </h1>

          <p>
            Monitor your deployed students, attendance,
            and immersion progress from one place.
          </p>
        </div>
      </div>

      {error && <div className={styles.errorBox} role="alert">
        <span>{dashboard ? 'Could not refresh attendance. Showing the last available data.' : error}</span>
        <button type="button" onClick={() => { setError(''); setRetry((value) => value + 1); }}>Try again</button>
      </div>}
      {overview && <section className={`${styles.statsGrid} ${styles.overviewStats}`} aria-label="Deployment summary">
        {metrics.map(({ label, value, detail, Icon, color }) => <div className={styles.statCard} key={label}>
          <div className={`${styles.statIcon} ${color}`}><Icon size={20} aria-hidden="true" /></div>
          <div className={styles.statContent}><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</div>
        </div>)}
      </section>}
      <div className={styles.overviewSplit}>
        <div className={styles.overviewLeft}>
          {dashboard ? <SupervisorCalendar dashboard={dashboard} useDeploymentDates /> : !error &&
            <p className={styles.panel} role="status">{scope ? 'Loading attendance…' : 'Attendance appears when a batch is selected.'}</p>}
        </div>
        <div className={styles.overviewRight}>
          <SupervisorReminders deploymentIds={scope?.requestIds} />
        </div>
      </div>

      <nav className={styles.overviewShortcuts} aria-labelledby="supervisor-shortcuts-title">
        <h2 id="supervisor-shortcuts-title">Shortcuts</h2>
        <ul>
          {overviewShortcuts.map(({ path, label, icon: Icon }) => <li key={path}>
            <Link className={styles.shortcutLink} to={`/dashboard/supervisor/${path}`}>
              <Icon size={18} aria-hidden="true" />
              <span>{label}</span>
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
          </li>)}
        </ul>
      </nav>

      <footer className={aboutStyles.footer} aria-hidden="true" />

    </div>
  );
}

function getUserName(user) {
  return (
    user?.first_name ||
    user?.name ||
    user?.email ||
    'Supervisor'
  );
}

export default SupervisorDashboard;
