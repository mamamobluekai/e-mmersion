import { useEffect, useState } from 'react';
import { Routes, Route, Navigate, Link } from 'react-router-dom';
import { Building2, CalendarDays, ChevronRight, ClipboardList, ClipboardPenLine, UsersRound } from 'lucide-react';
import { getSupervisorDashboard } from '../../../api/supervisorApi';

import DashboardLayout from '../sharedSidebar/DashboardLayout';
import DashboardTopNav from '../sharedSidebar/DashboardTopNav';
import SupervisorSidebar from './SupervisorSidebar';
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
  return (
    <DashboardLayout
      topNav={
        <DashboardTopNav
          user={user}
          onLogout={onLogout}
          title="Supervisor Dashboard"
        />
      }
      sidebar={<SupervisorSidebar />}
    >
      <Routes>
        <Route index element={<SupervisorOverview user={user} />} />
        <Route path="workplace-profile" element={<SupervisorWorkplaceProfile />} />

        <Route
          path="create-deployment-request"
          element={<Navigate to="/dashboard/supervisor/deployment-requests" replace />}
        />
        <Route path="deployment-requests" element={<PartnerDeployments role="supervisor" />} />

        <Route path="partner-institutions" element={<SupervisorPartnerInstitutions />} />

        <Route path="attendance" element={<SupervisorAttendance />} />
        <Route path="makeup-workdays" element={<MakeupWorkdays role="supervisor" />} />
        <Route path="attendance/makeup" element={<Navigate to="/dashboard/supervisor/makeup-workdays" replace />} />

        <Route path="student-progress" element={<SupervisorStudentProgress />} />

        <Route path="student-documentation" element={<SupervisorStudentDocumentation />} />

        <Route path="attendance-schedule" element={<SupervisorSchedule />} />

        <Route path="reports-concerns" element={<SupervisorReportsConcerns />} />

        <Route
          path="evaluate"
          element={<SupervisorEvaluateStudent />}
        />

        <Route
          path="evaluation"
          element={<SupervisorEvaluation />}
        />
        <Route path="student-feedback" element={<SupervisorStudentFeedback />} />

        <Route
          path="certifications"
          element={<SupervisorCertifications />}
        />

        <Route
          path="grade-appeals"
          element={<SupervisorGradeAppeals />}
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

function SupervisorOverview({ user }) {
  const [dashboard, setDashboard] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading) return;
      loading = true;
      try {
        const result = await getSupervisorDashboard(controller.signal);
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
    void load();
    const timer = window.setInterval(refreshVisible, 30000);
    window.addEventListener('focus', refreshVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshVisible);
    };
  }, [retry]);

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
          {dashboard ? <SupervisorCalendar dashboard={dashboard} /> : !error && <p className={styles.panel} role="status">Loading attendance…</p>}
        </div>
        <div className={styles.overviewRight}>
          <SupervisorReminders />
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
