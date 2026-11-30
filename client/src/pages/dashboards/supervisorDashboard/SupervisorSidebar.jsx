import DashboardSidebar from '../sharedSidebar/DashboardSidebar';
import UserProfileSettings from '../UserProfileSettings';
import styles from '../teacherDashboard/TeacherSidebarBatch.module.css';

import {
  ChartNoAxesColumn,
  ContactRound,
  Upload,
  Building2,
  CalendarDays,
  CalendarPlus,
  UsersRound,
  ClipboardPenLine,
  ClipboardCheck,
  ScrollText,
  User,
  Megaphone,
  FileText,
  Info,
  Star,
  Layers,
  Archive,
} from 'lucide-react';

const links = [
  {
    to: '/dashboard/supervisor',
    label: 'Dashboard',
    icon: ChartNoAxesColumn,
    end: true,
  },
  {
    to: '/dashboard/supervisor/workplace-profile',
    label: 'Workplace Profiles',
    icon: ContactRound,
  },
  {
    to: '/dashboard/supervisor/deployment-requests',
    label: 'Deployment Requests',
    icon: Upload,
    group: 'Pre-Immersion',
  },
  {
    to: '/dashboard/supervisor/partner-institutions',
    label: 'Partner Institutions',
    icon: Building2,
  },
  {
    to: '/dashboard/supervisor/attendance-schedule',
    label: 'Attendance Schedule',
    icon: CalendarDays,
  },
  {
    to: '/dashboard/supervisor/attendance',
    label: 'Student Attendance',
    icon: CalendarDays,
    group: 'Immersion Proper',
  },
  {
    to: '/dashboard/supervisor/makeup-workdays',
    label: 'Make-up Workdays',
    icon: CalendarPlus,
  },
  {
    to: '/dashboard/supervisor/student-progress',
    label: 'Student Progress',
    icon: UsersRound,
  },
  {
    to: '/dashboard/supervisor/student-documentation',
    label: 'Student Documentation',
    icon: FileText,
  },
  {
    to: '/dashboard/supervisor/reports-concerns',
    label: 'My Reports & Concerns',
    icon: FileText,
  },
  {
    to: '/dashboard/supervisor/evaluate',
    label: 'Evaluate Student',
    icon: ClipboardPenLine,
    group: 'Post-Work Immersion',
  },
  {
    to: '/dashboard/supervisor/post-immersion/student-completion',
    label: 'Student Completion',
    icon: ClipboardCheck,
  },
  {
    to: '/dashboard/supervisor/student-feedback',
    label: 'Student Feedback',
    icon: Star,
  },
  // 'Student Criteria' was retired: criteria are now edited from the
  // "Grading Criteria" modal on the Evaluate Student page.
  {
    to: '/dashboard/supervisor/grade-appeals',
    label: 'Grade Appeals',
    icon: FileText,
  },
  {
    to: '/dashboard/supervisor/certifications',
    label: 'Certifications',
    icon: ScrollText,
  },

  {
    to: '/dashboard/supervisor/announcements',
    label: 'Announcements',
    icon: Megaphone,
    group: 'Additional Features',
  },
  {
    to: '/dashboard/supervisor/archived-batches',
    label: 'Archived Batches',
    icon: Archive,
  },
  {
    to: '/dashboard/supervisor/profile',
    label: 'Settings',
    icon: User,
    // Phone only: opens in a slide-up sheet instead of navigating. Desktop
    // still navigates to the route above.
    sheet: UserProfileSettings,
    sheetTitle: 'Settings',
  },
  {
    to: '/dashboard/supervisor/about',
    label: 'About',
    icon: Info,
  },
];

function SupervisorSidebar({ isOpen, onClose, options, selection, selectBatch, loading, error, retry }) {
  return (
    <DashboardSidebar
      title="Supervisor"
      subtitle="Partner Institutions"
      links={links}
      aboveNav={<div className={styles.block}>
        <label className={styles.label} htmlFor="supervisor-sidebar-batch">
          <Layers size={14} aria-hidden="true" /> Work immersion batch
        </label>
        <select id="supervisor-sidebar-batch" className={styles.select} value={selection}
          disabled={loading || options.length === 0} onChange={(event) => selectBatch(event.target.value)}>
          {options.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
        </select>
        {loading && <p className={styles.hint} role="status">Loading batches…</p>}
        {!loading && !error && options.length === 0 && <p className={styles.hint}>No batches available.</p>}
        {error && <>
          <p className={styles.error} role="alert">Could not refresh batches.</p>
          <button type="button" className={styles.retry} onClick={retry}>Retry</button>
        </>}
      </div>}
      isOpen={isOpen}
      onClose={onClose}
    />
  );
}

export default SupervisorSidebar;
