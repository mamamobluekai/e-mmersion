import DashboardSidebar from '../sharedSidebar/DashboardSidebar';
import UserProfileSettings from '../UserProfileSettings';

import {
  Users,
  ClipboardList,
  Building2,
  Megaphone,
  User,
  LayoutDashboard,
  Send,
  Info,
  List,
  Layers,
  ListChecks,
  ArrowRightLeft,
  ChartNoAxesColumnIncreasing,
  ClipboardCheck,
  Archive,
} from 'lucide-react';

const links = [
  {
    to: '/dashboard/coordinator',
    label: 'Overview',
    icon: LayoutDashboard,
    end: true,
  },
  {
    to: '/dashboard/coordinator/student-list',
    label: 'Student List',
    icon: List,
    group: 'Pre-Work Immersion',
  },
  {
    to: '/dashboard/coordinator/special-students',
    label: 'Special Students',
    icon: Users,
  },
  {
    to: '/dashboard/coordinator/requirements',
    label: 'Student Requirements',
    icon: ClipboardList,
  },
  {
    to: '/dashboard/coordinator/partner-institutions',
    label: 'Partner Institutions',
    icon: Building2,
  },
  {
    to: '/dashboard/coordinator/deployment',
    label: 'Deployment Requests',
    icon: Send,
  },
  {
    to: '/dashboard/coordinator/batches',
    label: 'Batches',
    icon: Layers,
    group: 'Work Immersion Proper',
  },
  {
    to: '/dashboard/coordinator/reassignments',
    label: 'Student Reassignments',
    icon: ArrowRightLeft,
  },
  {
    to: '/dashboard/coordinator/student-progress',
    label: 'Student Progress',
    icon: ChartNoAxesColumnIncreasing,
  },
  {
    to: '/dashboard/coordinator/post-immersion/student-completion',
    label: 'Student Completion',
    icon: ClipboardCheck,
    group: 'Post-Work Immersion',
  },
  {
    to: '/dashboard/coordinator/evaluation-criteria',
    label: 'Evaluation Criteria',
    icon: ListChecks,
  },
  {
    to: '/dashboard/coordinator/archived-records',
    label: 'Archived Records',
    icon: Archive,
    group: 'Additional Features',
  },
  {
    to: '/dashboard/coordinator/announcements',
    label: 'Announcements',
    icon: Megaphone,
  },
  {
    to: '/dashboard/coordinator/profile',
    label: 'Settings',
    icon: User,
    // Phone only: opens in a slide-up sheet instead of navigating. Desktop
    // still navigates to the route above.
    sheet: UserProfileSettings,
    sheetTitle: 'Settings',
  },
  {
    to: '/dashboard/coordinator/about',
    label: 'About',
    icon: Info,
  },
];

function CoordinatorSidebar({ isOpen, onClose }) {
  return (
    <DashboardSidebar
      title="Coordinator"
      subtitle="Work Immersion Office"
      links={links}
      isOpen={isOpen}
      onClose={onClose}
    />
  );
}

export default CoordinatorSidebar;
