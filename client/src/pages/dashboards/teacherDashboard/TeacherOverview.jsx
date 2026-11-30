import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  Users,
  AlertCircle,
  ArrowRight,
  FolderOpen,
  Activity,
} from 'lucide-react';

import { getTeacherInstitutionOverview } from '../../../api/teacherApi';
import { useAuth } from '../../../context/AuthContext';
import { usePartnerInstitution } from '../../../hooks/usePartnerInstitution';
import styles from './TeacherOverview.module.css';

// Teacher routes the overview metric cards link to.
const ROUTES = {
  students: '/dashboard/teacher/students',
  attendance: '/dashboard/teacher/attendance',
  attendanceReports: '/dashboard/teacher/attendance-reports',
  evaluations: '/dashboard/teacher/evaluations',

  documentation: '/dashboard/teacher/student-documentation',
};

function TeacherDashboard({ user }) {
  // A teacher can be assigned to MULTIPLE partner institutions (an institution may also be
  // shared with other supervisors/teachers). `usePartnerInstitution` loads every
  // institution assigned to this teacher from the backend and keeps the selected
  // institution persisted, shared with the other teacher pages.
  const {
    institutions,
    institution: selectedInstitution,
    institutionId: selectedInstitutionId,
    institutionName,
    selectInstitution,
    loading: institutionsLoading,
    error: institutionsError,
    reload: reloadInstitutions,
  } = usePartnerInstitution();

  const { token } = useAuth();
  const [dashboard, setDashboard] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const placementIds = selectedInstitution?.batchIds;

  useEffect(() => {
    if (institutionsLoading || !selectedInstitutionId || !token) return undefined;

    let request;
    async function load() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const data = await getTeacherInstitutionOverview(selectedInstitutionId, token, controller.signal, placementIds);
        if (controller.signal.aborted) return;
        setDashboard({ institutionId: selectedInstitutionId, ...data });
        setLoadError(null);
      } catch (error) {
        if (controller.signal.aborted) return;
        setLoadError({
          institutionId: selectedInstitutionId,
          message: error.response?.data?.error || 'Could not load this partner institution’s overview.',
        });
      }
    }

    function refresh() {
      if (document.visibilityState === 'visible') {
        reloadInstitutions();
        load();
      }
    }

    load();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const interval = window.setInterval(refresh, 30000);
    return () => {
      request?.abort();
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [token, selectedInstitutionId, placementIds, institutionsLoading, reloadInstitutions]);

  const currentDashboard = dashboard?.institutionId === selectedInstitutionId ? dashboard : null;
  const error = loadError?.institutionId === selectedInstitutionId ? loadError.message : '';
  const loading = Boolean(selectedInstitutionId && !currentDashboard && !error);
  const studentCount = currentDashboard?.student_count || 0;
  const presentCount = currentDashboard?.present_count || 0;
  const docSummary = currentDashboard?.documentation || [];
  const absentCount = Math.max(studentCount - presentCount, 0);

  /* ---------------- Documentation (institution-scoped) ---------------- */

  const docTotal = docSummary.reduce(
    (sum, row) => sum + Number(row.total_docs || 0),
    0
  );

  const docGraded = docSummary.reduce(
    (sum, row) => sum + Number(row.graded_count || 0),
    0
  );

  const docPending = docSummary.reduce(
    (sum, row) => sum + Number(row.pending_count || 0),
    0
  );

  // Students who have submitted at least one documentation entry.
  const docSubmitters = docSummary.filter(
    (row) => Number(row.total_docs || 0) > 0
  ).length;

  // A student counts as "graded" once they have at least one graded doc.
  const docGradedStudents = docSummary.filter(
    (row) => Number(row.graded_count || 0) > 0
  ).length;

  const docNotGradedStudents = Math.max(
    docSummary.length - docGradedStudents,
    0
  );

  const docGradedPercentage =
    docSummary.length > 0
      ? Math.round((docGradedStudents / docSummary.length) * 100)
      : 0;

  const teacherName =
    user?.first_name ||
    user?.firstName ||
    user?.name ||
    user?.email ||
    'Teacher';

  const institutionNameDisplay =
    institutionName ||
    selectedInstitution?.name ||
    selectedInstitution?.institution_name ||
    'My Partner Institution';

  if (loading || institutionsLoading) {
    return (
      <div className={styles.loadingPage}>
        <div className={styles.spinner} />
        <p>Loading teacher dashboard...</p>
      </div>
    );
  }

  if (!selectedInstitutionId) {
    return (
      <div className={styles.page}>
        <section className={styles.pageHeader}>
          <div>
            <div className={styles.eyebrow}>
              <Activity size={15} />
              Teacher Portal
            </div>

            <h1>Good day, {teacherName}</h1>

            <p>
              Monitor your students, attendance, evaluations, and
              work immersion activities.
            </p>
          </div>

          <div className={styles.headerIcon}>
            <Activity size={22} />
          </div>
        </section>

        <div className={styles.emptyState}>
          <Users size={40} />
          <p role={institutionsError ? "alert" : undefined}>
            {institutionsError || 'No partner institution assigned. Contact your coordinator.'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      {/* Header */}
      <section className={styles.pageHeader}>
        <div>

          <h1>Good day, {teacherName}</h1>

          <p>
            Track student attendance, review documentation, and evaluate
            your students' work immersion progress.
          </p>
        </div>
      </section>

      {(error || institutionsError) && (
        <div className={styles.errorAlert} role="alert">
          <AlertCircle size={18} />
          <span>{error || institutionsError}</span>
        </div>
      )}

      {/* Main content */}
      <div className={styles.contentGrid}>
        {/* Attendance */}
        <section className={styles.card}>
          <div className={styles.cardHeader}>
            <div>
              <h2>Today's Attendance</h2>
              <p>Attendance status for your assigned students.</p>
            </div>
          </div>

          {/* Institution switcher — an institution can be shared with other
              supervisors, so switching here re-fetches the selected
              institution and recomputes the attendance pie below. */}
          {institutions.length > 0 && (
            <div className={styles.batchSwitcher}>
              {institutions.map((inst) => {
                const isActive =
                  Number(inst.id) === Number(selectedInstitutionId);

                return (
                  <button
                    key={inst.id}
                    type="button"
                    className={`${styles.batchChip} ${
                      isActive ? styles.batchChipActive : ''
                    }`}
                    onClick={() => selectInstitution(inst.id)}
                    aria-pressed={isActive}
                    title={inst.name}
                  >
                    {inst.name}
                  </button>
                );
              })}
            </div>
          )}

          {selectedInstitution && (
            <p className={styles.batchSwitcherLabel}>
              Showing: {institutionNameDisplay}
              {selectedInstitution.supervisor_name && <> · Supervisor {selectedInstitution.supervisor_name}</>}
            </p>
          )}

          <div className={styles.attendanceOverview}>
            <div className={styles.attendanceCircle}>
              <strong>
                {studentCount > 0
                  ? Math.round((presentCount / studentCount) * 100)
                  : 0}
                %
              </strong>

              <span>Present</span>
            </div>

            <div className={styles.attendanceLegend}>
              <div>
                <span className={styles.presentDot} />
                <div>
                  <strong>{presentCount}</strong>
                  <small>Present</small>
                </div>
              </div>

              <div>
                <span className={styles.absentDot} />
                <div>
                  <strong>{absentCount}</strong>
                  <small>Not recorded</small>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Documentation progress */}
        <section className={styles.card}>
          <div className={styles.cardHeader}>
            <div>
              <h2>Student Documentation</h2>
              <p>
                Documentation graded
                {institutionNameDisplay ? ` · ${institutionNameDisplay}` : ''}
              </p>
            </div>

            <Link
              className={styles.smallAction}
              to={ROUTES.documentation}
            >
              Open
              <ArrowRight size={14} />
            </Link>
          </div>

          {docSummary.length === 0 ? (
            <div className={styles.emptyState}>
              <FolderOpen size={28} />
              <p>No documentation records yet.</p>
            </div>
          ) : (
            <div className={styles.docOverview}>
              <div className={styles.docPie}>
                <svg
                  viewBox="0 0 42 42"
                  role="img"
                  aria-label={`${docGradedPercentage}% of students have graded documentation`}
                >
                  <circle
                    className={styles.docPieTrack}
                    cx="21"
                    cy="21"
                    r="15.9155"
                  />

                  <circle
                    className={styles.docPieValue}
                    cx="21"
                    cy="21"
                    r="15.9155"
                    strokeDasharray={`${docGradedPercentage} ${100 - docGradedPercentage}`}
                    strokeDashoffset="25"
                  />
                </svg>

                <div className={styles.docPieInner}>
                  <strong>{docGradedPercentage}%</strong>
                  <span>Graded</span>
                </div>
              </div>

              <div className={styles.docLegend}>
                <div>
                  <span className={styles.docDotGraded} />
                  <div>
                    <strong>{docGradedStudents}</strong>
                    <small>Students graded</small>
                  </div>
                </div>

                <div>
                  <span className={styles.docDotPending} />
                  <div>
                    <strong>{docNotGradedStudents}</strong>
                    <small>Not yet graded</small>
                  </div>
                </div>
              </div>

              <div className={styles.docStats}>
                <div className={styles.docStat}>
                  <strong>{docGraded}</strong>
                  <small>Docs graded</small>
                </div>

                <div className={styles.docStat}>
                  <strong>{docPending}</strong>
                  <small>To review</small>
                </div>

                <div className={styles.docStat}>
                  <strong>{docSubmitters}</strong>
                  <small>Submitted</small>
                </div>

                <div className={styles.docStat}>
                  <strong>{docTotal}</strong>
                  <small>Total docs</small>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      <section className={styles.roleSection} aria-label="Teacher responsibilities">
        <div className={styles.roleCard}>
          <p className={styles.eyebrow}>STUDENT ATTENDANCE</p>
          <p>Mark daily attendance, track present and absent students, and monitor institution participation.</p>
        </div>
        <div className={styles.roleCard}>
          <p className={styles.eyebrow}>STUDENT DOCUMENTATION</p>
          <p>Review submitted documentation, grade entries, and track completion across your institution.</p>
        </div>
        <div className={styles.roleCard}>
          <p className={styles.eyebrow}>STUDENT EVALUATIONS</p>
          <p>Evaluate student performance and record assessment results for work immersion.</p>
        </div>
      </section>
    </div>
  );
}

export default TeacherDashboard;
