import { Fragment, useLayoutEffect, useMemo, useRef } from 'react';
import { Link, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Archive, ArrowRight, Layers } from 'lucide-react';
import DashboardLayout from '../sharedSidebar/DashboardLayout';
import DashboardTopNav from '../sharedSidebar/DashboardTopNav';
import TeacherSidebar from './TeacherSidebar';
import TeacherOverview from './TeacherOverview';
import TeacherDocuments from './TeacherDocuments';
import LiveMap from './LiveMap';
import TeacherAttendance from './TeacherAttendance';
import MakeupWorkdays from '../MakeupWorkdays';
import TeacherStudents from './TeacherStudents';
import TeacherPartnerInstitutions from './TeacherPartnerInstitutions';
import StudentApprovals from './StudentApprovals';
import RequirementsReview from '../coordinatorDashboard/RequirementsReview';
import TeacherStudentEvaluations from './TeacherStudentEvaluations';
import StudentCompletion from '../StudentCompletion';
import TeacherStudentDocumentation from './TeacherStudentDocumentation';
import TeacherReportsConcerns from './TeacherReportsConcerns';
import TeacherSettings from './TeacherSettings';
import PartnerChat from '../../../components/social/PartnerChat';
import Announcements from '../Announcements/Announcements';
import UserProfileSettings from '../UserProfileSettings';
import ActivityHistory from '../ActivityHistory';
import { PartnerInstitutionProvider } from '../../../context/PartnerInstitutionProvider';
import { TeacherBatchProvider } from '../../../context/TeacherBatchProvider';
import { useTeacherBatch } from '../../../hooks/useTeacherBatch';
import { usePartnerInstitution } from '../../../hooks/usePartnerInstitution';
import SupervisorBatchArchive from '../supervisorDashboard/SupervisorBatchArchive';
import { getTeacherArchivedBatch, getTeacherArchivedStudent, reviewTeacherBatchArchive } from '../../../api/supervisorApi';
import About from '../About';
import styles from './TeacherBatchState.module.css';

function TeacherMakeupWorkdays() {
  const { institutionId, institution, loading, error, reload } = usePartnerInstitution();
  if (error) return <p role="alert">{error}{' '}<button type="button" onClick={reload}>Retry</button></p>;
  if (loading) return <p role="status">Loading partner institutions…</p>;
  if (!institutionId) return <p>No partner institution is assigned to you.</p>;
  return <MakeupWorkdays key={institutionId} role="teacher" institutionId={institutionId}
    scope={{ batchIds: new Set(institution.batchIds) }} />;
}

function TeacherStudentCompletion() {
  const { batch } = useTeacherBatch();
  const { institutionId, error, reload } = usePartnerInstitution();
  const filters = useMemo(() => ({ ...batch.filters, partnerId: institutionId }), [batch, institutionId]);
  if (!institutionId) return <p role="alert">{error || 'Choose a partner institution.'}{' '}
    {error && <button type="button" onClick={reload}>Retry</button>}</p>;
  return <StudentCompletion key={institutionId} sidebarFilters={filters} />;
}

function TeacherArchive() {
  const { archiveBatches, batch, error, reload, changeArchive, selectBatch } = useTeacherBatch();
  const navigate = useNavigate();
  const onArchivePage = useRef(false);
  useLayoutEffect(() => {
    onArchivePage.current = true;
    return () => { onArchivePage.current = false; };
  }, []);
  return <SupervisorBatchArchive teacher batches={archiveBatches || undefined} initialYear={batch?.year}
    error={error} retry={reload} loadBatch={getTeacherArchivedBatch} loadStudent={getTeacherArchivedStudent}
    loadReview={reviewTeacherBatchArchive}
    changeArchive={async (action, year, keys) => {
      await changeArchive(action, year, keys);
      if (action === 'restore' && onArchivePage.current) {
        selectBatch(keys[0]);
        navigate('/dashboard/teacher/overview');
      }
    }} />;
}

function BatchContent({ children, general = false }) {
  const { batch, loading, error, linkError, reload, selectBatch } = useTeacherBatch();
  if (linkError) return <div role="alert">{linkError}{' '}
    {batch && <button type="button" onClick={() => selectBatch(batch.key)}>Open available batch</button>}{' '}
    <Link to="/dashboard/teacher/archived-batches">Archived Batches</Link>
  </div>;
  const scopeKey = batch && `${batch.key}:${batch.deployments.map(({ request_id }) => request_id).join(',')}`;
  if (batch || general) return <Fragment key={scopeKey}>{children}</Fragment>;
  if (loading) return <p role="status">Loading immersion batches…</p>;
  if (error) return <p role="alert">{error}{' '}<button type="button" onClick={reload}>Retry</button></p>;
  return (
    <section className={styles.empty} aria-labelledby="teacher-batch-empty-title">
      <span className={styles.icon}><Layers size={28} strokeWidth={1.7} aria-hidden="true" /></span>
      <h2 id="teacher-batch-empty-title">No available immersion batches</h2>
      <p>Batches appear here when a coordinator assigns them to you.</p>
      <Link className={styles.archiveLink} to="/dashboard/teacher/archived-batches">
        <Archive size={17} aria-hidden="true" />
        View Archived Batches
        <ArrowRight size={17} aria-hidden="true" />
      </Link>
    </section>
  );
}

function TeacherRedirect({ to }) {
  const { search } = useLocation();
  return <Navigate to={{ pathname: to, search }} replace />;
}

function TeacherDashboard({ user, onLogout }) {
  return (
    <TeacherBatchProvider key={user?.id}>
    <PartnerInstitutionProvider>
    <DashboardLayout
      topNav={<DashboardTopNav user={user} onLogout={onLogout} title="Teacher Dashboard" />}
      sidebar={<TeacherSidebar />}
    >
      <Routes>
        <Route index element={<TeacherRedirect to="overview" />} />
        <Route path="overview" element={<BatchContent><TeacherOverview user={user} /></BatchContent>} />
         <Route path="students" element={<BatchContent><TeacherStudents /></BatchContent>} />
         <Route path="partner-institutions" element={<BatchContent><TeacherPartnerInstitutions /></BatchContent>} />
         <Route path="upload-students" element={<StudentApprovals />} />
         <Route path="requirements" element={<RequirementsReview showFinishedRecords />} />
         <Route path="evaluations" element={<BatchContent><TeacherStudentEvaluations /></BatchContent>} />
         <Route path="post-immersion/student-completion" element={<BatchContent><TeacherStudentCompletion /></BatchContent>} />
         <Route path="attendance" element={<BatchContent><TeacherAttendance /></BatchContent>} />
         <Route path="makeup-workdays" element={<BatchContent><TeacherMakeupWorkdays /></BatchContent>} />
         <Route path="attendance/makeup" element={<TeacherRedirect to="/dashboard/teacher/makeup-workdays" />} />
          <Route path="student-documentation" element={<BatchContent><TeacherStudentDocumentation /></BatchContent>} />
         <Route path="reports-concerns" element={<BatchContent general><TeacherReportsConcerns /></BatchContent>} />
         <Route path="announcements" element={<Announcements user={user} />} />
         <Route path="live-map" element={<BatchContent><LiveMap /></BatchContent>} />
         <Route path="archived-batches" element={<TeacherArchive />} />
         <Route path="appeals" element={<TeacherRedirect to="/dashboard/teacher/attendance" />} />
         <Route path="settings" element={<TeacherSettings />} />

         <Route path="group-chat" element={<PartnerChat user={user} />} />
         <Route path="profile" element={<UserProfileSettings />} />
         <Route path="settings/security" element={<UserProfileSettings section="security" />} />
         <Route path="settings/history" element={<ActivityHistory settingsPath="/dashboard/teacher/profile" />} />
         <Route path="about" element={<About user={user} />} />
         <Route path="documents" element={<TeacherDocuments user={user} />} />
         <Route path="*" element={<Navigate to="overview" replace />} />
       </Routes>
    </DashboardLayout>
    </PartnerInstitutionProvider>
    </TeacherBatchProvider>
  );
}

export default TeacherDashboard;
