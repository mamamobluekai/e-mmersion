
import DashboardSidebar from '../sharedSidebar/DashboardSidebar';

import {
  ChartNoAxesColumn,
  Users,
  Settings,
  User,
  Search,
  Upload,
  Archive,
  Info,
  ShieldCheck,
  ClipboardList,
  Bell,
  BookOpenCheck,
  BriefcaseBusiness,
  GraduationCap,
  CalendarCheck2,
} from 'lucide-react';

const links = [
  {
    to: '/dashboard/admin',
    label: 'Dashboard',
    icon: ChartNoAxesColumn,
    end: true,
  },
  {
    to: '/dashboard/admin/upload-users',
    label: 'Upload Users',
    icon: Upload,
    group: 'USER & ACCOUNT MANAGEMENT',
  },
  {
    to: '/dashboard/admin/users',
    label: 'User Management',
    icon: Users,
  },
  {
    to: '/dashboard/admin/coordinator-management',
    label: 'Coordinator Management',
    icon: ShieldCheck,
  },
  {
    to: '/dashboard/admin/deployments',
    label: 'Partner Deployments',
    icon: ClipboardList,
    group: 'WORK IMMERSION MANAGEMENT',
  },
  {
    to: '/dashboard/admin/student-monitoring',
    label: 'Student Monitoring',
    icon: GraduationCap,
    group: 'MONITORING',
  },
  {
    to: '/dashboard/admin/student-attendance-monitoring',
    label: 'Student Attendance Monitoring',
    icon: CalendarCheck2,
  },
  {
    to: '/dashboard/admin/teacher-monitoring',
    label: 'Teacher Monitoring',
    icon: BookOpenCheck,
  },
  {
    to: '/dashboard/admin/supervisor-monitoring',
    label: 'Supervisor Monitoring',
    icon: BriefcaseBusiness,
  },
  {
    to: '/dashboard/admin/archives',
    label: 'Archived Periods',
    icon: Archive,
    group: 'RECORDS',
  },
  {
    to: '/dashboard/admin/support-management',
    label: 'Support Inbox',
    icon: Bell,
    group: 'SYSTEM & SUPPORT',
  },
  {
    to: '/dashboard/admin/profile-change-requests',
    label: 'Profile Change Requests',
    icon: User,
  },
  {
    to: '/dashboard/admin/access-logs',
    label: 'Access Logs',
    icon: Search,
  },
  {
    to: '/dashboard/admin/login-activity',
    label: 'Login Activity',
    icon: ShieldCheck,
  },
  {
    to: '/dashboard/admin/settings',
    label: 'System Settings',
    icon: Settings,
  },
  {
    to: '/dashboard/admin/profile',
    label: 'Profile Settings',
    icon: User,
    group: 'Additional Features',
  },
  {
    to: '/dashboard/admin/about',
    label: 'About',
    icon: Info,
  },
];

function AdminSidebar({ isOpen, onClose }) {
  return (
    <DashboardSidebar
      title="Admin Panel"
      links={links}
      isOpen={isOpen}
      onClose={onClose}
    />
  );
}

export default AdminSidebar;
