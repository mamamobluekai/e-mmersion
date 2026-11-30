import { useLocation } from 'react-router-dom';
import DashboardSidebar from '../sharedSidebar/DashboardSidebar';
import TeacherPartnerSwitcher from './TeacherPartnerSwitcher';
import TeacherSidebarBatchSwitcher from './TeacherSidebarBatchSwitcher';
import UserProfileSettings from '../UserProfileSettings';

import {
  ChartNoAxesColumn,
  Users,
  Building2,
  ClipboardPenLine,
  CalendarDays,
  CalendarPlus,
  Map,
  FileText,
  Megaphone,
  User,
  FolderOpen,
  Info,
  Upload,
  ClipboardCheck,
  Archive,
} from 'lucide-react';

const links = [
  {
    to: '/dashboard/teacher',
    label: 'Dashboard',
    icon: ChartNoAxesColumn,
    end: true,
  },

  {
    to: '/dashboard/teacher/upload-students',
    label: 'Upload Students',
    icon: Upload,
    group: 'Pre-Immersion Deployment',
  },
  {
    to: '/dashboard/teacher/requirements',
    label: 'Requirements Review',
    icon: ClipboardCheck,
  },

  {
    to: '/dashboard/teacher/partner-institutions',
    label: 'Partner Institutions',
    icon: Building2,
    group: 'Work Immersion Proper',
    groupContent: <TeacherPartnerSwitcher />,
  },
  {
    to: '/dashboard/teacher/students',
    label: 'Students',
    icon: Users,
  },
  {
    to: '/dashboard/teacher/attendance',
    label: 'Attendance Monitor',
    icon: CalendarDays,
  },
  {
    to: '/dashboard/teacher/makeup-workdays',
    label: 'Make-up Workdays',
    icon: CalendarPlus,
  },

  {
    to: '/dashboard/teacher/live-map',
    label: 'Live Map',
    icon: Map,
  },

  {
    to: '/dashboard/teacher/student-documentation',
    label: 'Student Documentation',
    icon: FolderOpen,
  },

  {
    to: '/dashboard/teacher/evaluations',
    label: 'Student Grades',
    icon: ClipboardPenLine,
    group: 'Post-Work Immersion',
  },
  {
    to: '/dashboard/teacher/post-immersion/student-completion',
    label: 'Student Completion',
    icon: ClipboardCheck,
  },

  {
    to: '/dashboard/teacher/reports-concerns',
    label: 'Reports & Concerns',
    icon: FileText,
  },

  {
    to: '/dashboard/teacher/announcements',
    label: 'Announcements',
    icon: Megaphone,
    group: 'Additional Features',
  },
  {
    to: '/dashboard/teacher/archived-batches',
    label: 'Archived Batches',
    icon: Archive,
  },

  {
    to: '/dashboard/teacher/profile',
    label: 'Settings',
    icon: User,
    // Phone only: opens in a slide-up sheet instead of navigating. Desktop
    // still navigates to the route above.
    sheet: UserProfileSettings,
    sheetTitle: 'Settings',
  },
  {
    to: '/dashboard/teacher/about',
    label: 'About',
    icon: Info,
  },
];

// isOpen/onClose are injected by DashboardLayout. They were previously dropped,
// which left the teacher drawer permanently off-canvas on phones. Forwarded now so
// the mobile nav - and the Settings sheet opened from it - can actually be reached.
function TeacherSidebar({ isOpen, onClose }) {
  const { pathname } = useLocation();
  const intake = /\/(?:upload-students|requirements)\/?$/.test(pathname);
  return (
    <DashboardSidebar
      title="Teacher"
      subtitle="Work Immersion"
      links={intake ? links.map((link) => link.groupContent ? { ...link, groupContent: null } : link) : links}
      aboveNav={intake ? null : <TeacherSidebarBatchSwitcher />}
      isOpen={isOpen}
      onClose={onClose}
    />
  );
}

export default TeacherSidebar;
