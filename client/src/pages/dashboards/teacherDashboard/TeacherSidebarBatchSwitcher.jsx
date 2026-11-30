import { Layers } from 'lucide-react';
import { useTeacherBatch } from '../../../hooks/useTeacherBatch';
import styles from './TeacherSidebarBatch.module.css';

function TeacherSidebarBatchSwitcher() {
  const { batches, batch, selectBatch, loading, error, reload } = useTeacherBatch();
  const options = batches.map(({ key, label, finalDay, deployments }) => {
    const start = deployments.map(({ confirmed_schedule }) => confirmed_schedule?.start).filter(Boolean).sort()[0];
    const year = (start || finalDay)?.slice(0, 4);
    const name = deployments[0]?.batch_number ? `BATCH ${deployments[0].batch_number}` : label;
    return { key, label: year ? `${name} - ${year}` : name, deployment: deployments[0] };
  });
  return <div className={styles.block}>
    <label className={styles.label} htmlFor="teacher-sidebar-batch">
      <Layers size={14} aria-hidden="true" /> Work immersion batch
    </label>
    <select id="teacher-sidebar-batch" className={styles.select} value={batch?.key || ''}
      disabled={loading || !options.length} onChange={(event) => selectBatch(event.target.value)}>
      {options.map((option) => <option key={option.key} value={option.key}>
        {options.some((other) => other !== option && other.label === option.label)
          ? `${option.label} · ${option.deployment.partner_name} · ${option.deployment.request_id}` : option.label}
      </option>)}
    </select>
    {loading && <p className={styles.hint} role="status">Loading batches…</p>}
    {!loading && !error && !options.length && <p className={styles.hint}>No batches available.</p>}
    {error && <>
      <p className={styles.error} role="alert">{error}</p>
      <button type="button" className={styles.retry} onClick={reload}>Retry</button>
    </>}
  </div>;
}

export default TeacherSidebarBatchSwitcher;
