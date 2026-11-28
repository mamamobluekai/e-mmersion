import { useEffect, useRef, useState } from 'react';
import { Building2, Pencil, Plus, Save, Trash2, UserRound, X } from 'lucide-react';
import { getCoordinatorFeedbackSummary, getImmersionFeedbackCriteria, saveImmersionFeedbackCriteria } from '../../../api/evaluationApi';
import styles from '../ImmersionFeedback.module.css';
import requirementsStyles from './RequirementsReview.module.css';
import layout from './ImmersionFeedbackCriteria.module.css';

const sections = [
  { key: 'institution', label: 'Partner institution', Icon: Building2 },
  { key: 'supervisor', label: 'Workplace supervisor', Icon: UserRound },
];

const formatScore = (average) => average == null ? 'No ratings' : `${average.toFixed(2)} / 5`;

function CriteriaHeading({ Icon, label, as: Heading = 'h3' }) {
  return (
    <div className={styles.cardHeading}>
      <span className={styles.icon}><Icon size={20} aria-hidden="true" /></span>
      <Heading>{label}</Heading>
    </div>
  );
}

function RatingTable({ label, rows }) {
  if (!rows.length) return null;
  return (
    <div className={layout.ratingTable}>
      <table>
        <caption>{label}</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Evaluated</th><th scope="col">Average</th></tr></thead>
        <tbody>
          {rows.map(({ id, name, evaluated, total, average }) => (
            <tr key={id ?? name}>
              <th scope="row">{name}</th>
              <td>{evaluated} of {total}</td>
              <td>{formatScore(average)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EvaluationSummary() {
  const [batch, setBatch] = useState('all');
  const [revision, setRevision] = useState(0);
  const [options, setOptions] = useState({ batches: [], hasUngrouped: false });
  const [result, setResult] = useState(null);
  const key = `${batch}:${revision}`;
  const current = result?.key === key ? result : null;
  const { data, error } = current ?? {};

  useEffect(() => {
    const controller = new AbortController();
    getCoordinatorFeedbackSummary(batch, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      setOptions({ batches: data.batches, hasUngrouped: data.hasUngrouped });
      setResult({ key, data });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ key, error: error.message });
    });
    return () => controller.abort();
  }, [batch, key]);

  return (
    <section className={styles.card} aria-labelledby="feedback-summary-title">
      <div className={layout.sectionHeader}>
        <div>
          <h2 id="feedback-summary-title">Evaluation summary</h2>
          <p>Student feedback from your current deployment rosters.</p>
        </div>
        <label className={styles.field}>
          Deployment batch
          <select value={batch} onChange={(event) => setBatch(event.target.value)}>
            <option value="all">All batches</option>
            {options.batches.map(({ id, batch_number }) => <option key={id} value={id}>Batch {batch_number}</option>)}
            {options.hasUngrouped && <option value="ungrouped">Ungrouped deployments</option>}
          </select>
        </label>
      </div>
      {!current && <p role="status">Loading evaluation summary…</p>}
      {error && (
        <div className={layout.toolbar}>
          <p role="alert" className={styles.error}>{error}</p>
          <button className={styles.secondary} type="button" onClick={() => setRevision((value) => value + 1)}>Retry</button>
        </div>
      )}
      {data && (
        <>
          <dl className={layout.metrics}>
            <div><dt>Students evaluated</dt><dd>{data.evaluated} of {data.total}</dd></div>
            <div><dt>Awaiting feedback</dt><dd>{data.total - data.evaluated}</dd></div>
            <div><dt>Partner institution average</dt><dd>{formatScore(data.institutionAverage)}</dd></div>
            <div><dt>Workplace supervisor average</dt><dd>{formatScore(data.supervisorAverage)}</dd></div>
          </dl>
          {data.total > 0 ? (
            <>
              <p className={layout.summaryNote}>
                {Math.round(100 * data.evaluated / data.total)}% of rostered students evaluated.
                Averages use {data.responses} submitted {data.responses === 1 ? 'evaluation' : 'evaluations'}.
              </p>
              <div className={layout.breakdown}>
                <RatingTable label="By partner institution" rows={data.institutions} />
                <RatingTable label="By workplace supervisor" rows={data.supervisors} />
              </div>
            </>
          ) : <p className={layout.summaryNote}>This selection has no rostered students yet.</p>}
        </>
      )}
    </section>
  );
}

export default function ImmersionFeedbackCriteria() {
  const [criteria, setCriteria] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [request, setRequest] = useState(0);
  const editor = useRef(null);
  const isEditing = draft !== null;
  const hasChanges = draft && JSON.stringify(draft) !== JSON.stringify(criteria);

  useEffect(() => {
    const controller = new AbortController();
    getImmersionFeedbackCriteria(controller.signal).then((data) => setCriteria(data.criteria)).catch((err) => {
      if (!controller.signal.aborted) setError(err);
    });
    return () => controller.abort();
  }, [request]);

  useEffect(() => {
    const dialog = editor.current;
    if (isEditing && !dialog.open) dialog.showModal();
    if (!isEditing && dialog.open) dialog.close();
  }, [isEditing]);

  function reload() {
    setError(null);
    setNotice('');
    setCriteria(null);
    setDraft(null);
    setRequest((value) => value + 1);
  }

  function change(key, update) {
    setDraft((current) => ({ ...current, [key]: update(current[key]) }));
  }

  async function save(event) {
    event.preventDefault();
    if (!hasChanges || saving || error?.status === 409) return;
    setSaving(true);
    setError(null);
    setNotice('');
    try {
      const data = await saveImmersionFeedbackCriteria({ institution: draft.institution, supervisor: draft.supervisor }, draft.version);
      setCriteria(data.criteria);
      setDraft(null);
      setNotice('Evaluation criteria saved.');
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  function startEditing() {
    setError(null);
    setNotice('');
    setDraft(criteria);
  }

  function cancelEditing() {
    if (saving) return;
    if (error?.status === 409) {
      reload();
      return;
    }
    setError(null);
    setDraft(null);
  }

  return (
    <>
      <header className={`${requirementsStyles.page} ${requirementsStyles.pageHeader}`} aria-labelledby="evaluation-criteria-title">
        <div>
          <h1 id="evaluation-criteria-title">Evaluation Criteria</h1>
          <p>Track student evaluations and manage the statements students rate for partners and supervisors.</p>
        </div>
      </header>
      <div className={`${styles.page} ${styles.stack}`}>
        <EvaluationSummary />
        <div className={layout.sectionHeader}>
          <div><h2>Criteria</h2><p>These statements apply to the student evaluation form for every batch.</p></div>
          {criteria && (
            <button className={styles.secondary} type="button" aria-haspopup="dialog" onClick={startEditing}>
              <Pencil size={16} aria-hidden="true" /> Edit criteria
            </button>
          )}
        </div>
        {!isEditing && error && <p className={styles.error} role="alert">{error.message}</p>}
        {notice && <p className={styles.success} role="status">{notice}</p>}
        {!criteria && !error && <p role="status">Loading criteria…</p>}
        {!criteria && error && (
          <button className={styles.secondary} type="button" onClick={reload}>Reload criteria</button>
        )}
        {criteria && sections.map(({ key, label, Icon }) => (
          <section className={styles.card} key={key}>
            <CriteriaHeading Icon={Icon} label={label} as="h2" />
            <ol className={styles.rows}>
              {criteria[key].map((item) => <li key={item} className={layout.criterion}>{item}</li>)}
            </ol>
          </section>
        ))}
      </div>
      <dialog ref={editor} className={layout.editor} aria-labelledby="criteria-editor-title"
        onCancel={(event) => { event.preventDefault(); cancelEditing(); }}>
        {draft && (
          <form className={layout.editorForm} onSubmit={save}>
            <header className={layout.editorHeader}>
              <h2 id="criteria-editor-title">Edit evaluation criteria</h2>
              <button className={styles.secondary} type="button" aria-label="Close criteria editor"
                onClick={cancelEditing} disabled={saving}>
                <X size={18} aria-hidden="true" />
              </button>
            </header>
            <div className={`${styles.stack} ${layout.editorBody}`}>
              {error && <p className={styles.error} role="alert">{error.message}</p>}
              {error?.status === 409 && (
                <button className={styles.secondary} type="button" onClick={reload}>Reload criteria</button>
              )}
              {sections.map(({ key, label, Icon }) => (
                <fieldset className={styles.card} disabled={saving} key={key} aria-label={label}>
                  <CriteriaHeading Icon={Icon} label={label} />
                  <ol className={styles.rows}>
                    {draft[key].map((item, index) => (
                      <li key={index} className={styles.editRow}>
                        <label className={styles.field}>
                          Criterion {index + 1}
                          <textarea rows={2} required maxLength={140} value={item}
                            onChange={(event) => change(key, (items) => items.map((entry, position) => position === index ? event.target.value : entry))} />
                        </label>
                        <button className={styles.remove} type="button" aria-label={`Remove ${label.toLowerCase()} criterion ${index + 1}`}
                          disabled={draft[key].length === 1} onClick={() => change(key, (items) => items.filter((_, position) => position !== index))}>
                          <Trash2 size={18} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ol>
                  <button className={styles.secondary} type="button" disabled={draft[key].length >= 20}
                    onClick={() => change(key, (items) => [...items, ''])}>
                    <Plus size={17} aria-hidden="true" /> Add criterion
                  </button>
                </fieldset>
              ))}
            </div>
            <footer className={`${styles.footer} ${layout.editorFooter}`}>
              <button className={styles.secondary} type="button" onClick={cancelEditing} disabled={saving}>Cancel</button>
              <button className={styles.primary} type="submit" disabled={saving || !hasChanges || error?.status === 409}>
                <Save size={17} aria-hidden="true" /> {saving ? 'Saving…' : 'Save criteria'}
              </button>
            </footer>
          </form>
        )}
      </dialog>
    </>
  );
}
