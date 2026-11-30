import { Routes, Route, Navigate } from 'react-router-dom';
import DashboardLayout from '../sharedSidebar/DashboardLayout';
import DashboardTopNav from '../sharedSidebar/DashboardTopNav';
import CoordinatorSidebar from './CoordinatorSidebar';
import StudentList from './StudentList';
import RequirementsReview from './RequirementsReview';
import Supervisors from './Supervisors';
import PartnerDeployments from '../PartnerDeployments';
import { ChooseStudentsPage } from '../StudentDeploymentApprovals';
import UserProfileSettings from '../UserProfileSettings';
import ActivityHistory from '../ActivityHistory';
import Announcements from '../Announcements/Announcements';
import CoordinatorOverview from './CoordinatorOverview';
import About from '../About';
import SpecialStudents from './SpecialStudents';
import DeploymentBatches from './DeploymentBatches';
import CoordinatorArchive from './CoordinatorArchive';
import ImmersionFeedbackCriteria from './ImmersionFeedbackCriteria';
import CoordinatorReassignments from './CoordinatorReassignments';
import DeployedStudentProgress from './DeployedStudentProgress';
import StudentCompletion from '../StudentCompletion';

function CoordinatorDashboard({ user, onLogout }) {
  return (
    <DashboardLayout
      topNav={<DashboardTopNav user={user} onLogout={onLogout} title="Coordinator Dashboard" />}
      sidebar={<CoordinatorSidebar />}
    >
      <Routes>
        <Route index element={<CoordinatorOverview />} />
        <Route path="students" element={<Navigate to="/dashboard/coordinator/student-list" replace />} />
        <Route path="student-list" element={<StudentList />} />
        <Route path="special-students" element={<SpecialStudents />} />
        <Route path="upload-students" element={<Navigate to="/dashboard/coordinator/student-list" replace />} />
         <Route path="requirements" element={<RequirementsReview readOnly />} />
         <Route path="announcements" element={<Announcements user={user} />} />
         <Route path="batches/*" element={<DeploymentBatches />} />
         <Route path="archived-records" element={<CoordinatorArchive />} />
         <Route path="partner-institutions" element={<Supervisors />} />
         <Route path="evaluation-criteria" element={<ImmersionFeedbackCriteria />} />
         <Route path="supervisors" element={<Navigate to="/dashboard/coordinator/partner-institutions" replace />} />
         <Route path="deployment" element={<PartnerDeployments />} />
         <Route path="reassignments" element={<CoordinatorReassignments />} />
         <Route path="deployment/:requestId/students" element={<ChooseStudentsPage />} />
         <Route path="student-progress" element={<DeployedStudentProgress />} />
         <Route path="post-immersion/student-completion" element={<StudentCompletion coordinatorArchive />} />
         <Route path="deployment/monitoring" element={<Navigate to="/dashboard/coordinator/student-progress" replace />} />

         <Route path="profile" element={<UserProfileSettings />} />
         <Route path="settings/security" element={<UserProfileSettings section="security" />} />
         <Route path="settings/history" element={<ActivityHistory settingsPath="/dashboard/coordinator/profile" />} />
         <Route path="about" element={<About user={user} />} />
         <Route path="*" element={<Navigate to="students" replace />} />
      </Routes>
    </DashboardLayout>
  );
}

export default CoordinatorDashboard;
