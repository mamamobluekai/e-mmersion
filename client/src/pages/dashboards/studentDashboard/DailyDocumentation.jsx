import { useEffect, useState, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../../context/AuthContext';
import {
  getMySchedule,
  getMyAttendanceRecords,
} from '../../../api/attendanceApi';
import {
  uploadMyFile,
  submitDailyDoc,
  getMyDailyDocs,
} from '../../../api/fileApi';
import styles from './DailyDocumentation.module.css';

function normalizeDateKey(value) {
  if (!value) return '';
  const str = String(value);
  if (str.includes('T')) return str.substring(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  return str.slice(0, 10);
}

function workdayKey(batchId, date) {
  return `${batchId}:${normalizeDateKey(date)}`;
}

function formatDateLabel(value) {
  const key = normalizeDateKey(value);
  if (!key) return '';
  const [year, month, day] = key.split('-').map(Number);
  if (!year || !month || !day) return key;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(d.getTime())) return key;
  return d.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', {
    timeZone: 'Asia/Manila',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

const manilaDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
});

const MAX_FILE_SIZE = 20 * 1024 * 1024; // 20 MB, matches the server multer cap

function DailyDocumentation({ asOfDate, journeyDays, onDocumentationChanged }) {
  const { token } = useAuth();
  const [searchParams] = useSearchParams();
  const requestedDate = searchParams.get('date');
  const requestedBatch = searchParams.get('batch');
  const requestedDay = requestedDate && requestedBatch ? workdayKey(requestedBatch, requestedDate) : null;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [scheduleDays, setScheduleDays] = useState([]);
  const [attendanceMap, setAttendanceMap] = useState({});
  const [docMap, setDocMap] = useState({});

  const [showModal, setShowModal] = useState(false);
  const [activeDay, setActiveDay] = useState(null);
  const [docFile, setDocFile] = useState(null);
  const [reasoning, setReasoning] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [modalError, setModalError] = useState('');
  const [overwriteConfirm, setOverwriteConfirm] = useState(false);
  // Which day card is expanded (2x2 grid; click a card to open it).
  const [expandedDay, setExpandedDay] = useState(requestedDay);

  const loadAll = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError('');
    try {
      const [scheduleRes, attendanceRes, docsRes] = await Promise.all([
        getMySchedule(token, { includeHistoricalDays: true }),
        getMyAttendanceRecords(token),
        getMyDailyDocs({}),
      ]);

      const schedules = scheduleRes?.schedules || [];
      const attendance = {};
      (attendanceRes?.records || []).forEach((r) => {
        attendance[workdayKey(r.teacher_batch_id, r.date)] = r;
      });
      const docs = {};
      (docsRes?.docs || []).forEach((d) => {
        docs[workdayKey(d.teacher_batch_id, d.date)] = d;
      });

      const days = [];
      schedules.forEach((s) => {
        const dates = s.attendance_dates
          ? String(s.attendance_dates).split(',').map((d) => normalizeDateKey(d)).filter(Boolean)
          : [];
        dates.forEach((date, idx) => {
          days.push({
            key: workdayKey(s.teacher_batch_id, date),
            batchId: s.teacher_batch_id,
            batchLabel: s.batch_label,
            supervisorName: [s.supervisor_first_name, s.supervisor_last_name].filter(Boolean).join(' '),
            date,
            dayNumber: s.day_numbers?.[date] ?? idx + (s.first_day_number || 1),
            canSubmit: !s.historical || s.transferred,
          });
        });
      });

      days.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

      setScheduleDays(days);
      setAttendanceMap(attendance);
      setDocMap(docs);
    } catch (err) {
      setError(err.message || 'Failed to load daily documentation.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    setExpandedDay(requestedDay);
  }, [requestedDay]);

  useEffect(() => {
    if (!requestedDay || loading) return;
    document.getElementById(`documentation-day-${requestedDay}`)?.scrollIntoView({ block: 'center' });
  }, [requestedDay, loading]);

  const today = asOfDate ?? manilaDate.format(new Date());

  const expectedDays = journeyDays?.filter((day) => day.documentation.expected !== false)
    .map((day) => ({ key: workdayKey(day.teacher_batch_id, day.date), date: day.date })) ?? scheduleDays;
  const scheduledCount = expectedDays.length;
  const submittedCount = expectedDays.filter((day) => {
    const doc = docMap[day.key];
    return day.date <= today && ['submitted', 'reviewed', 'graded'].includes(doc?.status);
  }).length;
  const gradedCount = expectedDays.filter((day) => {
    const doc = docMap[day.key];
    return day.date <= today && ['reviewed', 'graded'].includes(doc?.status);
  }).length;
  const progressLabel = scheduledCount > 0 && gradedCount >= scheduledCount ? 'Completed' : 'In Progress';

  function openModal(day) {
    setActiveDay(day);
    setDocFile(null);
    setReasoning('');
    setModalError('');
    setOverwriteConfirm(false);
    setShowModal(true);
  }

  function closeModal() {
    if (submitting || uploading) return;
    setShowModal(false);
    setActiveDay(null);
    setDocFile(null);
    setReasoning('');
    setModalError('');
    setOverwriteConfirm(false);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (!activeDay) return;
    setModalError('');

    if (!docFile) {
      setModalError('Please attach a file (photo, PDF or document) as evidence.');
      return;
    }

    if (docFile.size > MAX_FILE_SIZE) {
      setModalError('File is too large. Maximum size is 20 MB.');
      return;
    }

    if (!reasoning.trim()) {
      setModalError('Please describe your activities and what you learned.');
      return;
    }

    const existingDoc = docMap[workdayKey(activeDay.batchId, activeDay.date)];
    if (existingDoc && existingDoc.status === 'submitted' && !overwriteConfirm) {
      setOverwriteConfirm(true);
      return;
    }

    setSubmitting(true);
    try {
      setUploading(true);
      const uploadRes = await uploadMyFile(docFile);
      setUploading(false);
      const fileId = uploadRes?.id || uploadRes?.file?.id || null;
      if (!fileId) {
        setModalError('Could not attach the file. Please try again.');
        setUploading(false);
        setSubmitting(false);
        return;
      }
      await submitDailyDoc({
        date: normalizeDateKey(activeDay.date),
        reasoning: reasoning.trim(),
        fileId,
        batchId: activeDay.batchId,
        day_number: activeDay.dayNumber,
      });
      setShowModal(false);
      setActiveDay(null);
      setDocFile(null);
      setReasoning('');
      void onDocumentationChanged?.();
      await loadAll();
    } catch (err) {
      setUploading(false);
      setModalError(err.message || 'Failed to submit documentation.');
    } finally {
      setSubmitting(false);
    }
  }

  function docStatusLabel(doc) {
    if (!doc) return 'Not Submitted';
    switch (doc.status) {
      case 'pending':
        return 'Draft';
      case 'submitted':
        return 'Submitted';
      case 'reviewed':
        return 'Reviewed';
      case 'graded':
        return doc.teacher_score != null ? `Graded: ${doc.teacher_score}/100` : 'Graded';
      default:
        return doc.status;
    }
  }

  if (loading) {
    return (
      <div className={styles.container}>
        <style>{`
          @import url('https://fonts.googleapis.com/css2?family=Lexend:wght@400;500;600;700;800&display=swap');
        `}</style>
        <div className={styles.pageHeader}>

          <h1 className={styles.title}>Daily Documentation</h1>
          <p className={styles.subtitle}>Loading your daily documentation…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={styles.container}>
        <style>{`
          @import url('https://fonts.googleapis.com/css2?family=Lexend:wght@400;500;600;700;800&display=swap');
        `}</style>
        <div className={styles.pageHeader}>

          <h1 className={styles.title}>Daily Documentation</h1>
        </div>
        <p className={styles.error} role="alert">{error}</p>
        <button type="button" className={styles.secondaryBtn} onClick={loadAll}>Try again</button>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Lexend:wght@400;500;600;700;800&display=swap');
      `}</style>

      <div className={styles.pageHeader}>
        <div>

          <h1 className={styles.title}>Daily Documentation</h1>
          <p className={styles.subtitle}>
            Upload a reflection and evidence for a scheduled workday.
          </p>
        </div>
      </div>

      {requestedDay && !scheduleDays.some((day) => day.key === requestedDay) && (
        <p role="status">This workday is no longer on your schedule.</p>
      )}

      <div className={styles.progressOverview}>
        <div className={styles.progressSummary}>
          <div className={styles.progressHeaderRow}>
            <h2>Documentation Progress</h2>
            <span className={`${styles.progressState} ${progressLabel === 'Completed' ? styles.progressStateDone : styles.progressStateInProgress}`}>
              {progressLabel}
            </span>
          </div>

          <div className={styles.progressStats}>
            <div className={styles.progressStat}>
              <span className={styles.progressStatLabel}>Expected Entries</span>
              <strong>{scheduledCount}</strong>
            </div>
            <div className={`${styles.progressStat} ${styles.progressStatDone}`}>
              <span className={styles.progressStatLabel}>Submitted</span>
              <strong>{submittedCount}</strong>
            </div>
            <div className={`${styles.progressStat} ${styles.progressStatGraded}`}>
              <span className={styles.progressStatLabel}>Reviewed</span>
              <strong>{gradedCount}</strong>
            </div>
          </div>
        </div>
      </div>

      {scheduleDays.length === 0 ? (
        <div className={styles.empty}>
          <p>No scheduled immersion days yet. Your teacher/coordinator will set the schedule.</p>
        </div>
      ) : (
        <div className={styles.list}>
          {scheduleDays.map((day) => {
            const key = normalizeDateKey(day.date);
            const missionKey = workdayKey(day.batchId, day.date);
            const rec = attendanceMap[missionKey];
            const doc = docMap[missionKey];
            const inTime = rec?.check_in_time ? formatTime(rec.check_in_time) : null;
            const outTime = rec?.check_out_time ? formatTime(rec.check_out_time) : null;
            const isToday = key === today;
            const isFuture = key > today;
            const docLabel = docStatusLabel(doc);
            const isExpanded = expandedDay === missionKey;
            // A submitted/reviewed/graded doc turns the status text green.
            const isSubmittedNow = ['submitted', 'reviewed', 'graded'].includes(doc?.status);
            const finalized = ['reviewed', 'graded'].includes(doc?.status);
            const editable = !isFuture && day.canSubmit && !finalized;
            const lockedReason = isFuture
              ? 'Not yet scheduled'
              : 'This placement has ended';

            return (
              <div
                key={day.key}
                id={`documentation-day-${missionKey}`}
                className={`${styles.item} ${isToday ? styles.itemToday : ''} ${isExpanded ? styles.itemOpen : ''}`}
              >
                <button
                  type="button"
                  className={styles.itemToggle}
                  onClick={() => setExpandedDay(isExpanded ? null : missionKey)}
                  aria-expanded={isExpanded}
                >
                  <span className={styles.itemToggleTop}>
                    <span className={styles.dayNumber}>Day {day.dayNumber}</span>
                    <span className={styles.itemDate}>{formatDateLabel(day.date)}</span>
                  </span>

                  <span className={styles.itemMeta}>
                    {day.batchLabel ? `${day.batchLabel}` : 'Batch'}
                    {day.supervisorName ? ` · ${day.supervisorName}` : ''}
                  </span>

                  <span className={styles.itemDoc}>
                    <span className={styles.itemDocLabel}>Documentation: </span>
                    <strong className={isSubmittedNow ? styles.docDone : styles.docPending}>
                      {docLabel}
                    </strong>
                  </span>

                  <span className={styles.chevron} aria-hidden="true">
                    {isExpanded ? 'Hide' : 'View'}
                  </span>
                </button>

                {isExpanded && (
                  <div className={styles.itemPanel}>
                    <div className={styles.itemAttendance}>
                      <span className={inTime ? styles.attDone : styles.attPending}>
                        Time In: {inTime || '—'}
                      </span>
                      <span className={outTime ? styles.attDone : styles.attPending}>
                        Time Out: {outTime || '—'}
                      </span>
                    </div>

                    {doc?.teacher_feedback && (
                      <div className={styles.feedback}>
                        <strong>Teacher feedback</strong>
                        <p>{doc.teacher_feedback}</p>
                      </div>
                    )}

                    <div className={styles.itemActions}>
                      {editable ? (
                        <button
                          type="button"
                          className={styles.primaryBtn}
                          onClick={() => openModal(day)}
                        >
                          {doc ? 'Edit Documentation' : 'Upload Documentation'}
                        </button>
                      ) : !finalized ? (
                        <div className={styles.locked}>
                          <span className={styles.lockedBadge}>Locked</span>
                          <span className={styles.lockedReason}>{lockedReason}</span>
                        </div>
                      ) : (
                        <button type="button" className={styles.secondaryBtn} disabled>
                          {docLabel}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {showModal && activeDay && (
        <div className={styles.modalBackdrop} onClick={closeModal}>
          <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <div>
                <div className={styles.modalEyebrow}>Upload Documentation</div>
                <h2>
                  Day {activeDay.dayNumber} — {formatDateLabel(activeDay.date)}
                </h2>
              </div>
              <button
                type="button"
                className={styles.modalClose}
                onClick={closeModal}
                disabled={submitting || uploading}
                aria-label="Close upload dialog"
              >
                ×
              </button>
            </div>
            <form onSubmit={handleSubmit} className={styles.modalBody}>
              <div className={styles.modalInfo}>
                Time In: {formatTime(attendanceMap[workdayKey(activeDay.batchId, activeDay.date)]?.check_in_time) || '—'} ·
                Time Out: {formatTime(attendanceMap[workdayKey(activeDay.batchId, activeDay.date)]?.check_out_time) || '—'}
              </div>

              {modalError && <div className={styles.error}>{modalError}</div>}

              {overwriteConfirm ? (
                <div className={styles.modalOverwriteConfirm}>
                  <p>
                    You already submitted documentation for this day. Submitting again will overwrite your previous submission.
                  </p>
                  <div className={styles.modalActions}>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={() => setOverwriteConfirm(false)}
                      disabled={submitting || uploading}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className={styles.primaryBtn}
                      onClick={handleSubmit}
                      disabled={submitting || uploading}
                    >
                      Confirm & Submit
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <label className={styles.label}>
                    Description / Reflection
                    <textarea
                      rows={5}
                      maxLength={2000}
                      value={reasoning}
                      onChange={(e) => setReasoning(e.target.value)}
                      placeholder="Describe the activities, what you learned, and any challenges faced today."
                    />
                  </label>

                  <label className={styles.label}>
                    Attach File (required)
                    <input
                      type="file"
                      accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx"
                      onChange={(e) => setDocFile(e.target.files?.[0] || null)}
                    />
                    <span className={styles.labelHint}>
                      Upload a photo, PDF, Word or Excel file as evidence for the day.
                    </span>
                  </label>

                  <div className={styles.modalActions}>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={closeModal}
                      disabled={submitting || uploading}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className={styles.primaryBtn}
                      disabled={submitting || uploading}
                    >
                  {uploading ? 'Uploading…' : submitting ? 'Submitting…' : 'Submit Documentation'}
                </button>
              </div>
              </>
            )}
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default DailyDocumentation;
