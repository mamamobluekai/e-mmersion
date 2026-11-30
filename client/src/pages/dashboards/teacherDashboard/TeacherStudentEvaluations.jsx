import { useEffect, useMemo, useState } from 'react';
import { BarChart3, Trophy, X } from 'lucide-react';
import { getTeacherBatchEvaluations } from '../../../api/teacherApi';
import { usePartnerInstitution } from '../../../hooks/usePartnerInstitution';
import { evaluationCategories } from '../../../utils/evaluationCategories';
import styles from './TeacherStudentEvaluations.module.css';

function percentageOf(ev) {
  if (!ev) return null;
  const percentage = ev.overall_percentage != null ? Number(ev.overall_percentage)
    : ev.overall_score != null ? Math.round(Number(ev.overall_score) * 2000) / 100 : null;
  return percentage > 0 && percentage <= 100 ? percentage : null;
}

function rankGrades(rows) {
  let previousScore;
  let rank = 0;
  return rows.sort((a, b) => (b.percentage ?? -1) - (a.percentage ?? -1) || a.name.localeCompare(b.name))
    .map((row, index) => {
      if (!row.evaluated) return { ...row, rank: null };
      if (row.percentage !== previousScore) rank = index + 1;
      previousScore = row.percentage;
      return { ...row, rank };
    });
}

const evaluationDate = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' });

function gradeFor(percentage) {
  if (percentage >= 90) return 'Outstanding';
  if (percentage >= 80) return 'Very Satisfactory';
  if (percentage >= 75) return 'Satisfactory';
  if (percentage >= 70) return 'Fair';
  if (percentage > 0) return 'Needs Improvement';
  return 'N/A';
}

// Student grades for the partner institution selected in the sidebar, with a ranking of the
// institution by evaluation score.
function TeacherStudentEvaluations() {
  const { institution, institutionId, loading: institutionsLoading, error: institutionError, reload } = usePartnerInstitution();
  const placementIds = institution?.batchIds;
  const [groups, setGroups] = useState([]);
  const [criteria, setCriteria] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showOverall, setShowOverall] = useState(false);
  const [showInstitutionRank, setShowInstitutionRank] = useState(false);
  const [selection, setSelected] = useState(null);
  const [search, setSearch] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!placementIds?.length) return;
    const request = new AbortController();
    async function load() {
      setLoading(true);
      setError('');
      setSelected(null);
      try {
        const data = await getTeacherBatchEvaluations(placementIds, request.signal);
        if (!request.signal.aborted) {
          setGroups(data.groups || []);
          setCriteria(data.criteria || []);
        }
      } catch (e) {
        if (!request.signal.aborted) setError(e.response?.data?.error || e.message);
      } finally {
        if (!request.signal.aborted) setLoading(false);
      }
    }
    load();
    return () => request.abort();
  }, [attempt, placementIds]);

  // Only the selected institution is shown; the sidebar switcher controls it.
  const group = useMemo(() => {
    const placements = groups.filter((entry) => Number(entry.partner_institution_id) === Number(institutionId) &&
      placementIds?.includes(entry.batch_id));
    if (!placements.length) return null;
    return {
      batch_label: placements[0].partner_institution_name || placements[0].batch_label,
      supervisor_name: [...new Set(placements.map((entry) => entry.supervisor_name))].join(', '),
      students: placements.flatMap((entry) => entry.students.map((student) => ({ ...student, batch_id: entry.batch_id, batch_label: entry.batch_label }))),
    };
  }, [groups, institutionId, placementIds]);

  const ranked = useMemo(() => {
    const rows = (group?.students || []).map((s) => {
      const percentage = percentageOf(s.evaluation);
      return {
        student_id: s.student_id,
        batch_id: s.batch_id,
        student_number: s.student_number,
        name: `${s.first_name} ${s.last_name}`.trim(),
        email: s.email,
        percentage,
        grade: gradeFor(percentage),
        batch_label: s.batch_label,
        updated_at: s.evaluation?.updated_at || s.evaluation?.created_at || null,
        evaluated: percentage !== null,
        evaluation: s.evaluation || null,
      };
    });

    return rankGrades(rows);
  }, [group]);

  const selected = ranked.find((row) => row.batch_id === selection?.batch_id && row.student_id === selection?.student_id);
  const searchText = search?.institutionId === institutionId ? search?.text ?? '' : '';
  const query = searchText.trim().toLowerCase();
  const visible = ranked.filter((row) => [row.name, row.student_number, row.batch_label]
    .some((value) => String(value ?? '').toLowerCase().includes(query)));

  // Overall ranking across EVERY institution the teacher handles.
  const overallRanked = useMemo(() => {
    const rows = groups.flatMap((g) =>
      (g.students || []).map((s) => {
        const percentage = percentageOf(s.evaluation);
        return {
          student_id: s.student_id,
          batch_id: g.batch_id,
          name: `${s.first_name} ${s.last_name}`.trim(),
          batch_label: [g.partner_institution_name, g.batch_label].filter(Boolean).join(' · '),
          percentage,
          grade: gradeFor(percentage),
          evaluated: percentage !== null,
        };
      })
    );

    return rankGrades(rows.filter((row) => row.evaluated));
  }, [groups]);

  // Per-criterion breakdown for the clicked student, so a teacher can see
  // which criterion is their strongest and which is weakest.
  const breakdown = useMemo(() => {
    if (!selected?.evaluation?.category_scores) return [];
    return evaluationCategories(selected.evaluation.category_scores, criteria)
      .map(({ id, name, percentage, indicators, ratings }) => ({
        id, name, percentage: ratings.some((rating) => /^[1-5]$/.test(String(rating))) ? percentage : null,
        items: indicators.map((label, index) => ({ label, rating: ratings[index] })),
      }))
      .filter((c) => c.items.length > 0)
      .sort((a, b) => (b.percentage ?? -1) - (a.percentage ?? -1));
  }, [selected, criteria]);

  const scoredCategories = breakdown.filter(({ percentage }) => percentage !== null);
  const strongest = scoredCategories[0];
  const weakest = scoredCategories.at(-1);

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h2>Student Grades</h2>
          <p className={styles.pageDescription}>
            Evaluation grades of your students in the partner institution selected in the sidebar.
          </p>
        </div>
        <div className={styles.headerActions}>
          <button
            type="button"
            className={styles.rankBtn}
            onClick={() => setShowInstitutionRank(true)}
            title="View the ranking of the selected partner institution"
          >
            <BarChart3 size={16} strokeWidth={2} aria-hidden="true" />
            Partner Institution Ranking
            {ranked.some((s) => s.evaluated) && (
              <span className={styles.rankBtnCount}>{ranked.filter((s) => s.evaluated).length}</span>
            )}
          </button>

          <button
            type="button"
            className={styles.rankBtn}
            onClick={() => setShowOverall(true)}
            title="View the top ranking across all partner institutions"
          >
            <Trophy size={16} strokeWidth={2} aria-hidden="true" />
            Top Ranking
            {overallRanked.length > 0 && (
              <span className={styles.rankBtnCount}>{overallRanked.length}</span>
            )}
          </button>
        </div>
      </div>

      {/* Per-criterion grades for the clicked student */}
      {selected && (
        <div
          className={styles.drawerOverlay}
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSelected(null);
          }}
        >
          <aside
            className={styles.drawer}
            role="dialog"
            aria-modal="true"
            aria-labelledby="student-criteria-title"
          >
            <div className={styles.rankModalHeader}>
              <div>
                <span className={styles.rankModalEyebrow}>Criteria Grades</span>
                <h3 id="student-criteria-title">{selected.name}</h3>
                <p>
                  {selected.student_number}
                  {selected.evaluated ? ` · Overall ${selected.percentage}% (${selected.grade})` : ' · Not yet evaluated'}
                </p>
              </div>
              <button
                type="button"
                className={styles.rankModalClose}
                onClick={() => setSelected(null)}
                aria-label="Close criteria grades"
              >
                <X size={18} />
              </button>
            </div>

            <div className={styles.drawerBody}>
              {!selected.evaluated ? (
                <p className={styles.empty}>This student has not been evaluated yet.</p>
              ) : breakdown.length === 0 ? (
                <p className={styles.empty}>No per-criterion ratings were recorded.</p>
              ) : (
                <>
                  <div className={styles.skillSummary}>
                    {strongest && (
                      <div className={styles.skillCard}>
                        <span className={styles.skillLabel}>Strongest</span>
                        <strong className={styles.skillName}>{strongest.name}</strong>
                        <span className={styles.skillScore}>{strongest.percentage}%</span>
                      </div>
                    )}
                      {weakest && weakest.percentage < strongest.percentage && (
                      <div className={`${styles.skillCard} ${styles.skillCardWeak}`}>
                        <span className={styles.skillLabel}>Weakest</span>
                        <strong className={styles.skillName}>{weakest.name}</strong>
                        <span className={styles.skillScore}>{weakest.percentage}%</span>
                      </div>
                    )}
                  </div>

                  {breakdown.map((cat) => (
                    <div key={cat.id} className={styles.criteriaBlock}>
                      <div className={styles.criteriaBlockHead}>
                        <span className={styles.criteriaBlockName}>{cat.name}</span>
                        <span className={styles.criteriaBlockPct}>{cat.percentage === null ? 'N/A' : `${cat.percentage}%`}</span>
                      </div>
                      <span className={styles.criteriaBlockBar}>
                        <span
                          className={styles.criteriaBlockFill}
                          style={{ width: `${Math.min(100, cat.percentage)}%` }}
                        />
                      </span>
                      <ul className={styles.criteriaBlockList}>
                        {cat.items.map((item, i) => (
                          <li key={`${cat.id}-${i}`} className={styles.criteriaItem}>
                            <span className={styles.criteriaItemLabel}>{item.label}</span>
                            <span className={styles.criteriaItemRating}>
                              {item.rating === 'N/A' || item.rating == null
                                ? 'N/A'
                                : `${item.rating} / 5`}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Overall ranking across all institutions */}
      {showOverall && (
        <div
          className={styles.drawerOverlay}
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowOverall(false);
          }}
        >
          <aside
            className={styles.drawer}
            role="dialog"
            aria-modal="true"
            aria-labelledby="overall-rank-title"
          >
            <div className={styles.rankModalHeader}>
              <div>
                <span className={styles.rankModalEyebrow}>All Partner Institutions</span>
                <h3 id="overall-rank-title">Top Ranking</h3>
                <p>Your students ranked from the highest score to the lowest.</p>
              </div>
              <button
                type="button"
                className={styles.rankModalClose}
                onClick={() => setShowOverall(false)}
                aria-label="Close ranking"
              >
                <X size={18} />
              </button>
            </div>

            <div className={styles.drawerBody}>
              {overallRanked.length === 0 ? (
                <p className={styles.empty}>No evaluated students yet.</p>
              ) : (
                <ol className={styles.rankModalList}>
                  {overallRanked.map((s) => (
                    <li key={`${s.batch_id}-${s.student_id}`} className={styles.rankModalRow}>
                      <span
                        className={`${styles.rankModalRank} ${
                          s.rank === 1
                            ? styles.rankFirst
                            : s.rank === 2
                              ? styles.rankSecond
                              : s.rank === 3
                                ? styles.rankThird
                                : ''
                        }`}
                      >
                        #{s.rank}
                      </span>
                      <span className={styles.rankModalName}>{s.name}</span>
                      <span className={styles.rankModalBatch}>{s.batch_label}</span>
                      <span className={styles.rankModalBar}>
                        <span
                          className={styles.rankModalFill}
                          style={{ width: `${Math.min(100, s.percentage)}%` }}
                        />
                      </span>
                      <span className={styles.rankModalScore}>{s.percentage}%</span>
                      <span className={styles.rankModalGrade}>{s.grade}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </aside>
        </div>
      )}

      {error || institutionError ? (
        <div className={styles.error} role="alert">{institutionError || error}{' '}
          <button type="button" onClick={institutionError ? reload : () => setAttempt((value) => value + 1)}>Retry</button>
        </div>
      ) : loading || institutionsLoading ? (
        <p className={styles.loading}>Loading...</p>
      ) : !institutionId ? (
        <p className={styles.empty}>Select a partner institution in the sidebar to view grades.</p>
      ) : !group ? (
        <p className={styles.empty}>No data for the selected partner institution.</p>
      ) : (
        <div className={styles.section}>
          <h3 className={styles.sectionTitle}>{group.batch_label}</h3>
          <p className={styles.muted} style={{ marginBottom: 0 }}>
            Supervisor: {group.supervisor_name}
          </p>
          {ranked.length > 0 && <label className={styles.gradeSearch}>
            Find a student
            <input type="search" placeholder="Name, student ID, or deployment" value={searchText}
              onChange={(event) => setSearch({ institutionId, text: event.target.value })} />
          </label>}

          {group.students.length === 0 ? (
            <p className={styles.empty}>No students in this partner institution.</p>
          ) : visible.length === 0 ? <p className={styles.empty}>No students match your search.</p> : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Rank</th>
                    <th>Student ID</th>
                    <th>Name</th>
                    <th>Deployment</th>
                    <th>Overall Score</th>
                    <th>Grade</th>
                    <th>Date Evaluated</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((s) => (
                    <tr
                      key={`${s.batch_id}-${s.student_id}`}
                      className={styles.clickableRow}
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelected(s)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelected(s);
                        }
                      }}
                      aria-label={`View criteria grades for ${s.name}`}
                    >
                      <td>{s.rank ? `#${s.rank}` : '—'}</td>
                      <td>{s.student_number}</td>
                      <td>{s.name}</td>
                      <td>{s.batch_label}</td>
                      <td>{s.evaluated ? `${s.percentage}%` : '-'}</td>
                      <td>{s.evaluated ? s.grade : '-'}</td>
                      <td>
                        {s.updated_at ? evaluationDate.format(new Date(s.updated_at)) : '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Partner institution ranking drawer */}
      {showInstitutionRank && (
        <div
          className={styles.drawerOverlay}
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowInstitutionRank(false);
          }}
        >
          <aside
            className={styles.drawer}
            role="dialog"
            aria-modal="true"
            aria-labelledby="institution-rank-title"
          >
            <div className={styles.drawerHeader}>
              <div>
                <span className={styles.rankModalEyebrow}>
                  {group?.batch_label || 'Selected Partner Institution'}
                </span>
                <h3 id="institution-rank-title">Partner Institution Ranking</h3>
                <p>Students in this partner institution ranked from highest to lowest.</p>
              </div>
              <button
                type="button"
                className={styles.rankModalClose}
                onClick={() => setShowInstitutionRank(false)}
                aria-label="Close partner institution ranking"
              >
                <X size={18} />
              </button>
            </div>

            <div className={styles.drawerBody}>
              {ranked.filter((s) => s.evaluated).length === 0 ? (
                <p className={styles.empty}>No evaluated students in this partner institution yet.</p>
              ) : (
                <ol className={styles.rankModalList}>
                  {ranked
                    .filter((s) => s.evaluated)
                    .map((s) => (
                      <li
                        key={`${s.batch_id}-${s.student_id}`}
                        className={`${styles.drawerRow} ${
                          s.rank === 1 ? styles.drawerRowTop : ''
                        }`}
                      >
                        <span
                          className={`${styles.rankModalRank} ${
                            s.rank === 1
                              ? styles.rankFirst
                              : s.rank === 2
                                ? styles.rankSecond
                                : s.rank === 3
                                  ? styles.rankThird
                                  : ''
                          }`}
                        >
                          #{s.rank}
                        </span>
                        <span className={styles.drawerName}>{s.name}</span>
                        <span className={styles.drawerScore}>{s.percentage}%</span>
                        <span className={styles.drawerBar}>
                          <span
                            className={styles.rankModalFill}
                            style={{ width: `${Math.min(100, s.percentage)}%` }}
                          />
                        </span>
                        <span className={styles.drawerGrade}>{s.grade}</span>
                      </li>
                    ))}
                </ol>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

export default TeacherStudentEvaluations;
