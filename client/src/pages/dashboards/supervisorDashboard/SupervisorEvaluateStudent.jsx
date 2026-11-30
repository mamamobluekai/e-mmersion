import { useEffect, useState, useMemo, useRef } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ListChecks,
  Plus,
  Save,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  getEvaluationCriteria,
  saveEvaluationCriteria,
  submitStudentEvaluation,
  getStudentEvaluation,
  getSupervisorEvaluationStudents,
} from '../../../api/evaluationApi';
import { evaluationCategories, isStudentStarRating, restoreEvaluationRatings, STUDENT_RATING_SCALE as RATING_SCALE } from '../../../utils/evaluationCategories';
import { StarRating } from '../../../components/shared/StarRating';
import styles from './SupervisorEvaluateStudent.module.css';

function initials(first, last) {  const f = String(first || '').trim().charAt(0);
  const l = String(last || '').trim().charAt(0);
  return `${f}${l}`.toUpperCase() || '?';
}

// Dates read as words, e.g. "August 15, 2026", so the table and the
// "Previously evaluated on" badge are unambiguous. created_at is a full
// timestamp, so the browser's locale date is the intended display.
function formatEvaluatedDate(value) {
  if (!value) return '-';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('en-US', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

const canEvaluate = (student) => Number(student.required_attendance_days) > 0 &&
  Number(student.attendance_days) >= Number(student.required_attendance_days);
const institutionName = (student) => student.partner_institution_name || student.batch_label || 'Partner institution';
const attendanceLabel = (student) => {
  const required = Number(student.required_attendance_days);
  return Number.isFinite(required) && required > 0
    ? `${student.attendance_days ?? 0} / ${required}`
    : 'Schedule unavailable';
};
const evaluationStatus = (student) => student.evaluation ? 'Evaluated' : canEvaluate(student) ? 'Ready to evaluate' : 'Attendance pending';

function SupervisorEvaluateStudent({ scope }) {
  const [criteria, setCriteria] = useState([]);
  const [criteriaVersion, setCriteriaVersion] = useState('');
  const [draftCriteria, setDraftCriteria] = useState([]);
  const [criteriaSaving, setCriteriaSaving] = useState(false);
  const [assignedStudents, setStudents] = useState([]);
  const batchIds = scope?.batchIds;
  const students = useMemo(() => batchIds
    ? assignedStudents.filter(({ batch_id }) => batchIds.has(batch_id)) : assignedStudents, [assignedStudents, batchIds]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);

  const [activeStudentId, setActiveStudentId] = useState(null);
  const [activeBatchId, setActiveBatchId] = useState(null);
  const [evalModalOpen, setEvalModalOpen] = useState(false);
  const [criteriaModalOpen, setCriteriaModalOpen] = useState(false);
  const [ratings, setRatings] = useState({});
  const [comments, setComments] = useState('');
  const [existingEvaluation, setExistingEvaluation] = useState(null);
  const [evaluationLoading, setEvaluationLoading] = useState(false);
  const [evaluationError, setEvaluationError] = useState('');
  const [rosterRequest, setRosterRequest] = useState(0);
  const [conflict, setConflict] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const dialog = useRef(null);

  const activeStudent = useMemo(
    () => students.find((s) => s.student_id === activeStudentId && s.batch_id === activeBatchId) || null,
    [students, activeStudentId, activeBatchId]
  );

  useEffect(() => {
    let cancelled = false;
    async function init() {
      setError('');
      setMessage('');
      const [rubric, roster] = await Promise.allSettled([
        getEvaluationCriteria(),
        getSupervisorEvaluationStudents(),
      ]);
      if (cancelled) return;
      if (rubric.status === 'fulfilled') {
        setCriteria(rubric.value.criteria || []);
        setCriteriaVersion(rubric.value.criteria_version || '');
      } else setCriteriaVersion('');
      if (roster.status === 'fulfilled') setStudents(roster.value.students || []);
      const failure = [rubric, roster].find((result) => result.status === 'rejected');
      if (failure) setError(failure.reason.message);
      setLoading(false);
    }
    init();
    return () => { cancelled = true; };
  }, [rosterRequest]);

  useEffect(() => {
    if (!evalModalOpen || !activeStudentId || loading) return;
    let cancelled = false;
    async function loadEvaluation() {
      try {
        const data = await getStudentEvaluation(activeStudentId, activeBatchId);
        if (cancelled) return;
        setExistingEvaluation(data.evaluation);
        setComments(data.evaluation?.comments || '');
        setRatings(restoreEvaluationRatings(data.evaluation?.category_scores, criteria));
      } catch (failure) {
        if (!cancelled) setEvaluationError(failure.message);
      } finally {
        if (!cancelled) setEvaluationLoading(false);
      }
    }
    loadEvaluation();
    return () => { cancelled = true; };
  }, [evalModalOpen, activeStudentId, activeBatchId, criteria, loading]);

  function reloadEvaluation() {
    setEvaluationError('');
    setEvaluationLoading(true);
    setLoading(true);
    setConflict(false);
    setError('');
    setMessage('');
    setRosterRequest((value) => value + 1);
  }

  function handleRatingChange(categoryId, indicatorIndex, value) {
    setRatings((prev) => {
      const catRatings = [...(prev[categoryId] || [])];
      catRatings[indicatorIndex] = value;
      return { ...prev, [categoryId]: catRatings };
    });
  }

  const computedScores = useMemo(() => {
    let totalWeighted = 0;
    let totalCounted = 0;

    const categoryScores = [];
    for (const cat of criteria) {
      const catRatings = ratings[String(cat.id)] || [];
      const indicators = cat.indicators || [];
      let sum = 0;
      for (let i = 0; i < indicators.length; i++) {
        const r = catRatings[i];
        if (isStudentStarRating(r)) sum += Number(r);
      }

      const counted = indicators.length;
      const categoryScore = counted > 0 ? sum / counted : 0;
      const categoryPercentage = counted > 0 ? Math.round((categoryScore / 5) * 10000) / 100 : 0;

      if (counted > 0) {
        totalWeighted = totalWeighted + sum;
        totalCounted = totalCounted + counted;
      }

      categoryScores.push({
        category_id: cat.id,
        category_name: cat.category_name,
        indicators,
        ratings: catRatings,
        category_score: counted > 0 ? Math.round(categoryScore * 100) / 100 : 0,
        category_percentage: categoryPercentage,
        counted,
      });
    }

    const rawOverall = totalCounted > 0 ? totalWeighted / totalCounted : 0;
    const overallScore = Math.round(rawOverall * 100) / 100;
    const overallPercentage = totalCounted > 0 ? Math.round((rawOverall / 5) * 10000) / 100 : 0;

    return { category_scores: categoryScores, overall_score: overallScore, overall_percentage: overallPercentage };
  }, [criteria, ratings]);

  const isComplete = useMemo(() => {
    if (!activeStudentId || !criteria.length) return false;
    for (const cat of criteria) {
      const catRatings = ratings[String(cat.id)] || [];
      const indicators = cat.indicators || [];
      for (let i = 0; i < indicators.length; i++) {
        if (!isStudentStarRating(catRatings[i])) return false;
      }
    }
    return true;
  }, [criteria, ratings, activeStudentId]);

  // Escape closes whichever modal is open, and the page must not scroll behind.
  useEffect(() => {
    const anyOpen = evalModalOpen || criteriaModalOpen;
    if (!anyOpen) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (saving || criteriaSaving) return;
      if (criteriaModalOpen) setCriteriaModalOpen(false);
      else setEvalModalOpen(false);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [evalModalOpen, criteriaModalOpen, saving, criteriaSaving]);

  useEffect(() => {
    if (!evalModalOpen && !criteriaModalOpen) return;
    const modal = dialog.current;
    if (!modal) return;
    const previous = document.activeElement;
    modal.focus();
    function keepFocus(event) {
      if (event.key !== 'Tab') return;
      const controls = Array.from(modal.querySelectorAll('button, input, select, textarea, [href]'))
        .filter((control) => !control.matches(':disabled') && control.getClientRects().length);
      const first = controls[0];
      const last = controls.at(-1);
      if (!first || !controls.includes(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
    modal.addEventListener('keydown', keepFocus);
    return () => {
      modal.removeEventListener('keydown', keepFocus);
      if (previous?.isConnected) previous.focus();
    };
  }, [evalModalOpen, criteriaModalOpen]);

  // -----------------------------
  // Criteria editing
  // This page used to be reachable only through the (now removed) "Student
  // Criteria" sidebar page, which was the sole place criteria could be edited.
  // The criteria modal therefore stays editable and saves through the same API,
  // so nothing is lost by retiring that page.
  // -----------------------------

  function renameCategory(categoryId, name) {
    setDraftCriteria((current) =>
      current.map((c) => (c.id === categoryId ? { ...c, category_name: name } : c))
    );
  }

  function setIndicator(categoryId, indicatorIndex, value) {
    setDraftCriteria((current) =>
      current.map((c) => {
        if (c.id !== categoryId) return c;
        const indicators = [...(c.indicators || [])];
        indicators[indicatorIndex] = value;
        return { ...c, indicators };
      })
    );
  }

  function addIndicator(categoryId) {
    setDraftCriteria((current) =>
      current.map((c) =>
        c.id === categoryId
          ? { ...c, indicators: [...(c.indicators || []), 'New indicator'] }
          : c
      )
    );
  }

  function removeIndicator(categoryId, indicatorIndex) {
    setDraftCriteria((current) =>
      current.map((c) => {
        if (c.id !== categoryId) return c;
        const indicators = [...(c.indicators || [])];
        indicators.splice(indicatorIndex, 1);
        return { ...c, indicators };
      })
    );
  }

  function addCategory() {
    setDraftCriteria((current) => [
      ...current,
      { id: `new-${Date.now()}`, category_name: 'New Category', indicators: ['New indicator'] },
    ]);
  }

  function removeCategory(categoryId) {
    setDraftCriteria((current) => current.filter((c) => c.id !== categoryId));
  }

  async function handleSaveCriteria(e) {
    e.preventDefault();
    if (criteriaSaving) return;
    setCriteriaSaving(true);
    setError('');
    setMessage('');
    try {
      const saved = await saveEvaluationCriteria(draftCriteria, criteriaVersion);
      setCriteria(saved.criteria);
      setCriteriaVersion(saved.criteria_version);
      setCriteriaModalOpen(false);
      setMessage('Evaluation criteria updated successfully.');
    } catch (err) {
      setError(err.message);
    } finally {
      setCriteriaSaving(false);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (saving || loading || evaluationLoading || evaluationError || conflict || !criteriaVersion) return;
    if (!activeStudent) {
      setError('Please select a student to evaluate.');
      return;
    }
    if (!canEvaluate(activeStudent)) {
      setError('The student must complete their required workdays before an evaluation can be saved.');
      return;
    }
    if (!isComplete) {
      setError('Please rate all indicators before submitting.');
      return;
    }
    if (!computedScores.overall_score) {
      setError('The grading criteria must include at least one indicator.');
      return;
    }
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const formattedScores = {};
      for (const { id } of criteria) {
        formattedScores[id] = { indicators: ratings[id] };
      }

      const payload = {
        studentId: Number(activeStudentId),
        batchId: Number(activeStudent.batch_id),
        partnerInstitutionId: activeStudent.partner_institution_id,
        criteriaVersion,
        evaluationVersion: existingEvaluation?.evaluation_version ?? null,
        categoryScores: formattedScores,
        comments: comments || null,
      };
      const data = await submitStudentEvaluation(payload);
      setMessage(existingEvaluation ? 'Evaluation updated successfully.' : 'Evaluation submitted successfully.');
      setExistingEvaluation(data.evaluation);
      setStudents((current) => current.map((s) =>
        s.student_id === activeStudentId && s.batch_id === activeBatchId
          ? { ...s, evaluation: data.evaluation }
          : s
      ));
    } catch (e) {
      setError(e.message);
      setConflict(e.code === 'EVALUATION_CHANGED' || e.code === 'CRITERIA_CHANGED');
    } finally {
      setSaving(false);
    }
  }

  function openEvaluation(student) {
    setExistingEvaluation(null);
    setRatings({});
    setComments('');
    setEvaluationError('');
    setConflict(false);
    setEvaluationLoading(true);
    setActiveStudentId(student.student_id);
    setActiveBatchId(student.batch_id);
    setEvalModalOpen(true);
    setError('');
    setMessage('');
  }

  // Closing keeps activeStudentId so the table row stays highlighted, but the
  // modal goes away. Escape and backdrop clicks route here too.
  function closeEvaluation() {
    if (!saving) setEvalModalOpen(false);
  }

  const evaluatedCount = students.filter((s) => s.evaluation).length;
  const readyCount = students.filter((s) => !s.evaluation && canEvaluate(s)).length;
  const query = search.trim().toLowerCase();
  const visibleStudents = students.filter((student) =>
    (!statusFilter || evaluationStatus(student) === statusFilter) &&
    [student.first_name, student.last_name, `${student.first_name} ${student.last_name}`, student.student_number,
      institutionName(student), student.batch_label].some((value) => String(value ?? '').toLowerCase().includes(query))
  );

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
      <div className={styles.pageHeaderText}>
          <h1>Evaluate Student</h1>
          <p>Evaluate students after they complete their required workdays.</p>
        </div>
        <div className={styles.pageHeaderActions}>
          <button
            type="button"
            className={styles.btn}
            disabled={!criteriaVersion}
            aria-haspopup="dialog"
            onClick={() => { setDraftCriteria(criteria); setError(''); setMessage(''); setCriteriaModalOpen(true); }}
          >
            <ListChecks size={15} />
            Grading Criteria
          </button>
        </div>
      </div>

      {/* Success and errors are floating toasts rather than inline banners:
          the inline version sat above the fold and, while the evaluation modal
          was open, was rendered behind the overlay and invisible. */}
      {message && (
        <div className={`${styles.toast} ${styles.toastSuccess}`} role="status">
          <span className={styles.toastIcon} aria-hidden="true">
            <CheckCircle2 size={16} />
          </span>
          <span className={styles.toastBody}>{message}</span>
          <button
            type="button"
            className={styles.toastClose}
            aria-label="Dismiss"
            onClick={() => setMessage('')}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {error && (
        <div className={`${styles.toast} ${styles.toastError}`} role="alert">
          <span className={styles.toastIcon} aria-hidden="true">
            <AlertCircle size={16} />
          </span>
          <span className={styles.toastBody}>{error}</span>
          <button
            type="button"
            className={styles.toastClose}
            aria-label="Dismiss"
            onClick={() => setError('')}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Evaluation Records - shown first so progress is visible before
          picking a student to rate. */}
      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <div>
            <h2>Evaluation Records</h2>
            <p>
              {evaluatedCount} evaluated · {readyCount} ready · {students.length - evaluatedCount - readyCount} awaiting attendance
            </p>
          </div>
        </div>

        <div className={styles.cardBody}>
          {error && !evalModalOpen && !criteriaModalOpen && (
            <button className={styles.btnSecondary} type="button" onClick={() => {
              setLoading(true);
              setRosterRequest((value) => value + 1);
            }}>Reload evaluation records</button>
          )}
          {students.length > 0 && (
            <div className={styles.filters}>
              <label className={styles.filterField}>Search students or placements
                <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
              </label>
              <div className={styles.filterField}>
                <label htmlFor="evaluate-student-status">Status</label>
                <select id="evaluate-student-status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                  <option value="">All statuses</option>
                  {['Ready to evaluate', 'Attendance pending', 'Evaluated'].map((status) => <option key={status}>{status}</option>)}
                </select>
              </div>
            </div>
          )}
          {loading ? <p role="status">Loading deployed students…</p> : students.length === 0 ? (
            error ? null :
            <div className={styles.empty}>No students deployed at your partner institutions yet.</div>
          ) : visibleStudents.length === 0 ? (
            <div className={styles.empty}>No students match your filters.</div>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Student and placement</th>
                    <th>Attendance Days</th>
                    <th>Overall Rating</th>
                    <th>Date Evaluated</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleStudents.map((s) => {
                    const evaluation = s.evaluation;
                    const isEvaluated = Boolean(evaluation);
                    const percentage = evaluation?.overall_percentage ?? (evaluation?.overall_score != null ?
                      Math.round((Number(evaluation.overall_score) / 5) * 10000) / 100 : null);
                    const mayOpen = canEvaluate(s) || isEvaluated;
                    return (
                      <tr
                        key={s.batch_id + ":" + s.student_id}
                        className={s.student_id === activeStudentId && s.batch_id === activeBatchId ? styles.rowActive : ''}
                      >
                        <td>
                          <span className={styles.studentCell}>
                            <span className={styles.avatar}>
                              {initials(s.first_name, s.last_name)}
                            </span>
                            <span className={styles.studentCellText}>
                              <span className={styles.studentCellName}>
                                {s.first_name} {s.last_name}
                              </span>
                              <span className={styles.studentCellMeta}>
                                {s.student_number} · {institutionName(s)}
                              </span>
                              {s.batch_label && <span className={styles.studentCellMeta}>{s.batch_label}</span>}
                            </span>
                          </span>
                        </td>
                        <td data-label="Attendance days">{attendanceLabel(s)}</td>
                        <td data-label="Overall rating">
                          {percentage != null ? (
                            <>
                              <span className={styles.ratingCell}>{percentage}%</span>
                              <span className={styles.scoreBarTrack}>
                                <span
                                  className={styles.scoreBarFill}
                                  style={{ width: `${Math.min(100, percentage)}%` }}
                                />
                              </span>
                            </>
                          ) : (
                            '-'
                          )}
                        </td>
                        <td data-label="Date evaluated">{formatEvaluatedDate(evaluation?.created_at)}</td>
                        <td data-label="Status">
                          <span
                            className={`${styles.badge} ${
                              isEvaluated ? styles.badgeApproved : styles.badgePending
                            }`}
                          >
                            {evaluationStatus(s)}
                          </span>
                        </td>
                        <td>
                          {mayOpen && <button type="button" className={styles.btnSecondary}
                            disabled={!criteriaVersion} aria-haspopup="dialog"
                            aria-label={`${isEvaluated ? 'View evaluation for' : 'Evaluate'} ${s.first_name} ${s.last_name}`}
                            onClick={() => openEvaluation(s)}>
                            {isEvaluated ? 'Open evaluation' : 'Evaluate'}
                          </button>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {evalModalOpen && activeStudent ? (
        <div
          className={styles.modalOverlay}
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeEvaluation();
          }}
        >
          <div
            className={styles.modal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="eval-modal-title"
            ref={dialog}
            tabIndex={-1}
          >
            <div className={styles.cardHeader}>
              <div>
                <h2 id="eval-modal-title">
                  {canEvaluate(activeStudent) ? (existingEvaluation ? 'Re-evaluate' : 'Evaluate') : 'View evaluation'}{' '}
                  {activeStudent.first_name} {activeStudent.last_name}
                </h2>
                <p>
                  {activeStudent.student_number} · {institutionName(activeStudent)} · Grade{' '}
                  {activeStudent.grade_level || '-'} · {activeStudent.track_strand || '-'} ·{' '}
                  {activeStudent.email}
                </p>
                {!canEvaluate(activeStudent) && (
                  <p style={{ color: '#b45309', marginTop: 6, fontSize: 13 }}>
                    Attendance days: {attendanceLabel(activeStudent)}
                  </p>
                )}
              </div>
              <button
                type="button"
                className={styles.modalClose}
                aria-label="Close"
                disabled={saving}
                onClick={closeEvaluation}
              >
                <X size={16} />
              </button>
            </div>

            <div className={styles.modalBody}>
              {(loading || evaluationLoading) && <p role="status">Loading evaluation…</p>}
              {evaluationError && <p role="alert">{evaluationError}</p>}
              {(evaluationError || conflict || !criteriaVersion) && !loading && !evaluationLoading && (
                <button type="button" className={styles.btnSecondary} onClick={reloadEvaluation}>Reload evaluation</button>
              )}
              {!loading && !evaluationLoading && !evaluationError && <>
              {existingEvaluation && (
                <div className={styles.existingBadge}>
                  <CheckCircle2 size={15} />
                  Previously evaluated on {formatEvaluatedDate(existingEvaluation.created_at)} ·
                  Overall Score: <strong>{existingEvaluation.overall_score}</strong>
                </div>
              )}

              {!canEvaluate(activeStudent) && existingEvaluation && (
                <>
                  {evaluationCategories(existingEvaluation.category_scores, criteria).map((category) => (
                    <section className={styles.categoryCard} key={category.id}>
                      <h3 className={styles.categoryTitle}>{category.name}</h3>
                      <ul className={styles.savedRatings}>
                        {category.indicators.map((indicator, index) => {
                          const rating = category.ratings[index];
                          return <li key={index}>{indicator} <strong>{isStudentStarRating(rating) ? `${rating}/5` : 'Not rated'}</strong></li>;
                        })}
                      </ul>
                    </section>
                  ))}
                  {existingEvaluation.comments && <section><h3>Supervisor comments</h3><p>{existingEvaluation.comments}</p></section>}
                </>
              )}

              {canEvaluate(activeStudent) && <>
              <div className={styles.scaleLegend}>
                <span className={styles.scaleLegendTitle}>Rating scale</span>
                <div className={styles.scaleLegendItems}>
                  {RATING_SCALE.map((opt) => (
                    <span key={opt.value} className={styles.scaleLegendItem}>
                      <span className={styles.scaleStars} aria-hidden="true">
                        {Array.from({ length: opt.value }, (_, i) => (
                          <Star key={i} size={11} fill="currentColor" />
                        ))}
                      </span>
                      {opt.value} — {opt.label}
                    </span>
                  ))}
                </div>
              </div>

              <form onSubmit={handleSubmit}>
              {criteria.map((cat) => {
                const catRatings = ratings[String(cat.id)] || [];
                return (
                  <div key={cat.id} className={styles.categoryCard}>
                    <h4 className={styles.categoryTitle}>{cat.category_name}</h4>
                    <table className={styles.ratingTable}>
                      <thead>
                        <tr>
                          <th>Indicator</th>
                          <th className={styles.ratingCol}>Rating</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(cat.indicators || []).map((ind, indIndex) => (
                          <tr key={indIndex}>
                            <td>{ind}</td>
                            <td>
                              <StarRating
                                name={ind}
                                value={catRatings[indIndex] || ''}
                                allowNA={false}
                                onChange={(v) =>
                                  handleRatingChange(String(cat.id), indIndex, v)
                                }
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <div className={styles.categoryScore}>
                      <span>Category Score</span>
                      <strong>
                        {cat.indicators?.length > 0 && cat.indicators.every((_, index) => isStudentStarRating(catRatings[index]))
                          ? `${
                              computedScores.category_scores.find((cs) => cs.category_id === cat.id)
                                ?.category_percentage || 0
                            }%`
                          : '-'}
                      </strong>
                    </div>
                  </div>
                );
              })}

              <div className={styles.summaryCard}>
                <div className={styles.summaryItem}>
                  <span className={styles.summaryLabel}>Overall Score</span>
                  <span className={styles.summaryValue}>
                    {isComplete
                      ? `${computedScores.overall_percentage}%`
                      : '-'}
                  </span>
                </div>
                <div className={styles.summaryItem}>
                  <span className={styles.summaryLabel}>Completion</span>
                  <span className={styles.summaryValue}>{isComplete ? 'Complete' : 'Incomplete'}</span>
                </div>
              </div>

              <label className={styles.filterField} style={{ marginTop: 18 }}>
                Comments / Suggestions
                <textarea
                  className={styles.textarea}
                  value={comments}
                  onChange={(e) => setComments(e.target.value)}
                  placeholder="Enter comments or suggestions for the student..."
                  rows={4}
                />
              </label>

              <div className={styles.actions}>
                <button type="submit" className={styles.btn} disabled={saving || conflict || !criteriaVersion || !isComplete || !computedScores.overall_score}>
                  <Save size={15} />
                  {saving ? 'Saving...' : existingEvaluation ? 'Update Evaluation' : 'Submit Evaluation'}
                </button>
                <button type="button" className={styles.btnSecondary} onClick={closeEvaluation} disabled={saving}>
                  Cancel
                </button>
              </div>
            </form>
            </>}
            </>}
            </div>
          </div>
        </div>
      ) : null}

      {criteriaModalOpen ? (
        <div
          className={styles.modalOverlay}
          role="presentation"
          onMouseDown={(e) => {
            if (!criteriaSaving && e.target === e.currentTarget) setCriteriaModalOpen(false);
          }}
        >
          <div
            className={styles.modal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="criteria-modal-title"
            ref={dialog}
            tabIndex={-1}
          >
            <div className={styles.cardHeader}>
              <div>
                <h2 id="criteria-modal-title">Grading Criteria</h2>
                <p>Shared categories and indicators for work immersion evaluations.</p>
              </div>
              <button
                type="button"
                className={styles.modalClose}
                aria-label="Close"
                disabled={criteriaSaving}
                onClick={() => setCriteriaModalOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSaveCriteria} className={styles.modalBody}>
              <div className={styles.scaleLegend}>
                <span className={styles.scaleLegendTitle}>Rating scale</span>
                <div className={styles.scaleLegendItems}>
                  {RATING_SCALE.map((opt) => (
                    <span key={opt.value} className={styles.scaleLegendItem}>
                      <span className={styles.scaleStars} aria-hidden="true">
                        {Array.from({ length: opt.value }, (_, i) => (
                          <Star key={i} size={11} fill="currentColor" />
                        ))}
                      </span>
                      {opt.value} — {opt.label}
                    </span>
                  ))}
                </div>
              </div>

              {draftCriteria.length === 0 ? (
                <div className={styles.empty}>No criteria yet. Add a category to begin.</div>
              ) : (
                draftCriteria.map((cat) => (
                  <div key={cat.id} className={styles.categoryCard}>
                    <div className={styles.criteriaCatHeader}>
                      <input
                        className={styles.criteriaCatName}
                        value={cat.category_name || ''}
                        onChange={(e) => renameCategory(cat.id, e.target.value)}
                        aria-label="Category name"
                      />
                      <button
                        type="button"
                        className={styles.iconBtn}
                        aria-label={`Delete ${cat.category_name || 'category'}`}
                        onClick={() => removeCategory(cat.id)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>

                    <ul className={styles.criteriaList}>
                      {(cat.indicators || []).map((ind, indIndex) => (
                        <li key={indIndex} className={styles.criteriaRow}>
                          <span className={styles.criteriaIndex}>{indIndex + 1}</span>
                          <input
                            className={styles.criteriaInput}
                            value={ind}
                            onChange={(e) => setIndicator(cat.id, indIndex, e.target.value)}
                            aria-label={`Indicator ${indIndex + 1}`}
                          />
                          <button
                            type="button"
                            className={styles.iconBtn}
                            aria-label={`Remove indicator ${indIndex + 1}`}
                            onClick={() => removeIndicator(cat.id, indIndex)}
                          >
                            <X size={14} />
                          </button>
                        </li>
                      ))}
                    </ul>

                    <div className={styles.criteriaCatActions}>
                      <button
                        type="button"
                        className={styles.btnSecondary}
                        onClick={() => addIndicator(cat.id)}
                      >
                        <Plus size={15} />
                        Add Indicator
                      </button>
                    </div>
                  </div>
                ))
              )}

              <button
                type="button"
                className={styles.btnSecondary}
                onClick={addCategory}
              >
                <Plus size={15} />
                Add Category
              </button>

              <div className={styles.modalActions}>
                <button
                  type="button"
                  className={styles.btnSecondary}
                  onClick={() => setCriteriaModalOpen(false)}
                  disabled={criteriaSaving}
                >
                  Close
                </button>
                <button type="submit" className={styles.btn} disabled={criteriaSaving}>
                  <Save size={15} />
                  {criteriaSaving ? 'Saving...' : 'Save Criteria'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default SupervisorEvaluateStudent;
