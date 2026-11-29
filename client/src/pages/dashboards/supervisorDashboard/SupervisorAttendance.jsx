import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import deploymentStyles from '../PartnerDeployments.module.css';
import { exportSupervisorAttendance, getSupervisorBatches, getSupervisorBatchAttendance, reviewSupervisorAttendanceAppeal, verifySupervisorAttendance } from '../../../api/supervisorApi';
import ExportButton from '../../../components/CoordinatorExportButton';
import Feedback from '../../../components/Feedback';
import AppealDrawer from './AppealDrawer';
import styles from './SupervisorAttendance.module.css';

const manilaTime = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit',
});
const calendarDate = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric',
});

function formatTime(value) {
  const time = value && new Date(value);
  return time && !Number.isNaN(time.getTime()) ? manilaTime.format(time) : '-';
}

function formatDayLabel(day, date) {
  return date ? `Day ${day} · ${calendarDate.format(new Date(`${date}T00:00:00Z`))}` : `Day ${day}`;
}

const APPEAL_STATUS_LABELS = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
};

function SupervisorAttendance() {
  const [batches, setBatches] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [attendanceResult, setAttendanceResult] = useState(null);
  const [batchError, setBatchError] = useState('');
  const [batchRetry, setBatchRetry] = useState(0);
  const [attendanceRetry, setAttendanceRetry] = useState(0);
  const [selectedDate, setSelectedDate] = useState(null);
  const [exportScope, setExportScope] = useState('day');
  const [activeAppeal, setActiveAppeal] = useState(null);
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const [verificationId, setVerificationId] = useState(null);
  const [verificationError, setVerificationError] = useState('');

  async function verifyRecord(recordId) {
    setVerificationId(recordId);
    setVerificationError('');
    try {
      await verifySupervisorAttendance(selectedId, recordId);
      setAttendanceRetry((value) => value + 1);
    } catch (error) {
      setVerificationError(error.message || 'Could not verify attendance.');
    } finally {
      setVerificationId(null);
    }
  }

  const openAppeal = (appeal, student, day, label) => {
    setActiveAppeal({
      id: appeal.id,
      label,
      studentName: `${student.first_name} ${student.last_name}`,
      studentNumber: student.student_number,
      gradeLevel: student.grade_level,
      trackStrand: student.track_strand,
      day,
      dayDate: student.days?.[String(day)]?.date || null,
      excuse: appeal.excuse,
      status: appeal.status,
      teacherComment: appeal.teacher_comment,
      fileUrl: appeal.file_url,
      fileName: appeal.file_name,
      submittedAt: appeal.created_at,
      reviewedAt: appeal.reviewed_at,
    });
    setReviewError('');
  };

  // Approving writes the appeal to the attendance record server-side, so reload
  // afterwards rather than guessing at the new status / check-in state.
  const handleReview = async (status, comment) => {
    if (!activeAppeal?.id || reviewing) return;
    setReviewing(true);
    setReviewError('');
    try {
      const { appeal } = await reviewSupervisorAttendanceAppeal(activeAppeal.id, { status, comment });
      setActiveAppeal((current) => (current?.id === appeal.id
        ? { ...current, status: appeal.status, teacherComment: appeal.teacher_comment, reviewedAt: appeal.reviewed_at }
        : current));
      setAttendanceRetry((value) => value + 1);
    } catch (err) {
      setReviewError(err.message || 'Failed to save the decision.');
    } finally {
      setReviewing(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    getSupervisorBatches({ includeStudents: false, signal: controller.signal })
      .then(({ batches: items }) => {
        if (controller.signal.aborted) return;
        const list = items || [];
        setBatches(list);
        setSelectedId(list[0]?.request_id ?? null);
        setBatchError('');
      })
      .catch((err) => { if (!controller.signal.aborted) setBatchError(err.message); });
    return () => controller.abort();
  }, [batchRetry]);

  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    getSupervisorBatchAttendance(selectedId, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setAttendanceResult({ batchId: selectedId, data, retry: attendanceRetry });
      })
      .catch((err) => {
        if (!controller.signal.aborted) setAttendanceResult({ batchId: selectedId, error: err.message, retry: attendanceRetry });
      });
    return () => controller.abort();
  }, [selectedId, attendanceRetry]);

  const current = attendanceResult?.batchId === selectedId && attendanceResult?.retry === attendanceRetry ? attendanceResult : null;
  const attendance = current?.data;
  const { students = [], days = [], dates = [], today } = attendance || {};
  const date = dates.includes(selectedDate) ? selectedDate
    : dates.findLast((candidate) => candidate <= today) || dates[0];
  const selectedDay = days[dates.indexOf(date)];
  const dayRows = students.flatMap((student) => {
    const record = student.days?.[selectedDay];
    return record ? [{ student, record }] : [];
  });
  const counts = dayRows.reduce((result, { record }) => {
    result[record.status_key] = (result[record.status_key] || 0) + 1;
    return result;
  }, {});
  const canExport = exportScope === 'batch' ? students.length > 0 : dayRows.length > 0;

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h2>Student Attendance</h2>
          <p>Review scheduled attendance by deployment and export a day or the full deployment.</p>
          <Link className={deploymentStyles.back} to="/dashboard/supervisor/makeup-workdays">Make-up workdays</Link>
        </div>
      </div>

      {batchError && <div className={styles.inlineError}>
        <Feedback type="error" message={batchError} />
        <button type="button" className={styles.retryButton} onClick={() => {
          setBatchError('');
          setBatchRetry((value) => value + 1);
        }}>Try again</button>
      </div>}
      {batches?.length > 0 && <div className={styles.dayPicker}>
        <label htmlFor="attendance-batch">Deployment</label>
        <select id="attendance-batch" className={styles.daySelect} value={selectedId || ''}
          onChange={(event) => {
            setSelectedId(Number(event.target.value));
            setSelectedDate(null);
            setActiveAppeal(null);
          }}>
          {batches.map((batch) => <option key={batch.request_id} value={batch.request_id}>{batch.batch_label}</option>)}
        </select>
      </div>}

      {!batchError && (batches === null ? <p className={styles.loading} role="status">Loading deployments…</p>
        : batches.length === 0 && <p className={styles.empty}>No approved deployments are assigned to you yet.</p>)}
      {current?.error ? <div className={styles.inlineError}>
        <Feedback type="error" message={current.error} />
        <button type="button" className={styles.retryButton} onClick={() => setAttendanceRetry((value) => value + 1)}>Try again</button>
      </div> : selectedId && !current ? <p className={styles.loading} role="status">Loading attendance…</p>
        : attendance && days.length === 0 ? <p className={styles.empty}>This deployment has no agreed workdays.</p>
          : attendance && <section className={styles.dayCard}>
          <div className={styles.dayToolbar}>
            <div className={styles.dayPicker}>
              <label htmlFor="attendance-day">Immersion day</label>
              <select
                id="attendance-day"
                className={styles.daySelect}
                value={date ?? ''}
                onChange={(event) => setSelectedDate(event.target.value)}
              >
                {days.map((day, index) => (
                  <option key={day} value={dates[index]}>
                    {formatDayLabel(day, dates[index])}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.exportTools}>
              <label className={styles.exportRange}>Export range
                <select className={`${styles.daySelect} ${styles.exportSelect}`} value={exportScope} onChange={(event) => setExportScope(event.target.value)}>
                  <option value="day">Selected day</option>
                  <option value="batch">Whole deployment</option>
                </select>
              </label>
              <ExportButton key={selectedId} disabled={!canExport}
                message={exportScope === 'day' ? `Export ${formatDayLabel(selectedDay, date)}.` : 'Export all scheduled days for this deployment.'}
                onExport={(format) => exportSupervisorAttendance(selectedId, exportScope === 'day' ? date : null, format)} />
            </div>
            {dayRows.length > 0 && <div className={styles.dayStats}>
              <span className={styles.dayStatTotal}>{dayRows.length} scheduled</span>
              {counts.complete > 0 && <span className={styles.dayStatGood}>{counts.complete} present</span>}
              {counts.in > 0 && <span className={styles.dayStatMuted}>{counts.in} checked in</span>}
              {counts.absent > 0 && <span className={styles.dayStatBad}>{counts.absent} absent</span>}
              {counts.excused > 0 && <span className={styles.dayStatMuted}>{counts.excused} excused</span>}
              {counts.incomplete > 0 && <span className={styles.dayStatMuted}>{counts.incomplete} incomplete</span>}
              {counts.missing > 0 && <span className={styles.dayStatMuted}>{counts.missing} without records</span>}
            </div>}
          </div>

          {verificationError && <p role="alert">{verificationError}</p>}
          {dayRows.length === 0 ? (
            <p className={styles.empty}>No students are scheduled for this day in this deployment.</p>
          ) : (
            <ul className={styles.dayList}>
              {dayRows.map(({ student, record }) => {
                const status = record.status_key;
                return (
                  <li key={student.student_id} className={styles.dayListItem}>
                    <span className={styles.dayListAvatar}>
                      {`${student.first_name?.charAt(0) || ''}${student.last_name?.charAt(0) || ''}`.toUpperCase()}
                    </span>
                    <span className={styles.dayListName}>
                      <strong>{student.first_name} {student.last_name}</strong>
                      <span>
                        {[student.student_number, student.grade_level, student.track_strand].filter(Boolean).join(' · ') || '-'}
                      </span>
                    </span>
                    <span className={styles.dayListStatus}>
                      <span className={`${styles.pill} ${styles['pill_' + status]}`}>
                        {record.can_verify ? 'Awaiting verification' : record.status_label}
                      </span>
                      {record && (record.check_in_time || record.check_out_time) && (
                        <span className={styles.timeRow}>
                          {formatTime(record.check_in_time)} to {formatTime(record.check_out_time)}
                        </span>
                      )}
                      {record.can_verify && <button type="button" className={styles.appealButton}
                        disabled={verificationId !== null} onClick={() => verifyRecord(record.record_id)}>
                        {verificationId === record.record_id ? 'Verifying…' : 'Verify attendance'}
                      </button>}
                      {record?.appeal_time_in && (
                        <button
                          type="button"
                          className={`${styles.appealButton} ${styles['appealBtn_' + (record.appeal_time_in.status || 'pending')]}`}
                          onClick={() => openAppeal(record.appeal_time_in, student, selectedDay, 'Time In')}
                          title={`Time In appeal — ${APPEAL_STATUS_LABELS[record.appeal_time_in.status] || 'Pending'}`}
                        >
                          <span className={styles.appealDot} aria-hidden="true" />
                          Time In Appeal
                          <span className={styles.appealButtonStatus}>
                            {APPEAL_STATUS_LABELS[record.appeal_time_in.status] || 'Pending'}
                          </span>
                        </button>
                      )}
                      {record?.appeal_time_out && (
                        <button
                          type="button"
                          className={`${styles.appealButton} ${styles['appealBtn_' + (record.appeal_time_out.status || 'pending')]}`}
                          onClick={() => openAppeal(record.appeal_time_out, student, selectedDay, 'Time Out')}
                          title={`Time Out appeal — ${APPEAL_STATUS_LABELS[record.appeal_time_out.status] || 'Pending'}`}
                        >
                          <span className={styles.appealDot} aria-hidden="true" />
                          Time Out Appeal
                          <span className={styles.appealButtonStatus}>
                            {APPEAL_STATUS_LABELS[record.appeal_time_out.status] || 'Pending'}
                          </span>
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>}

      {activeAppeal && (
        <AppealDrawer
          appeal={activeAppeal}
          onClose={() => setActiveAppeal(null)}
          onReview={handleReview}
          reviewing={reviewing}
          reviewError={reviewError}
        />
      )}
    </div>
  );
}

export default SupervisorAttendance;
