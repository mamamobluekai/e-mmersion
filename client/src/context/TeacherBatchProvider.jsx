import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { changeTeacherBatchArchive, getTeacherBatchArchive } from '../api/supervisorApi';
import { TeacherBatchContext } from './teacherBatchContext';

const scopedPaths = new Set([
  '', 'overview', 'students', 'partner-institutions', 'evaluations',
  'post-immersion/student-completion', 'attendance', 'makeup-workdays',
  'student-documentation', 'reports-concerns', 'live-map',
]);

export function TeacherBatchProvider({ children }) {
  const { user, token } = useAuth();
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const scoped = scopedPaths.has(pathname.replace(/^\/dashboard\/teacher\/?/, '').replace(/\/$/, ''));
  const requestedPlacement = scoped ? params.get('batch') : null;
  const storageKey = `wim-teacher-immersion-batch:${user?.id}`;
  const [state, setState] = useState({ batches: null, error: '' });
  const [selectedKey, setSelectedKey] = useState(() => {
    try { return localStorage.getItem(storageKey); } catch { return null; }
  });
  const pending = useRef(null);

  const reload = useCallback(async () => {
    if (!token || pending.current) return;
    const request = new AbortController();
    pending.current = request;
    try {
      const { batches } = await getTeacherBatchArchive(request.signal);
      if (!request.signal.aborted) setState((previous) =>
        !previous.error && JSON.stringify(previous.batches) === JSON.stringify(batches) ? previous : { batches, error: '' });
    } catch (error) {
      if (!request.signal.aborted) setState((previous) => ({ ...previous, error: error.message }));
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }, [token]);

  useEffect(() => {
    const refreshVisible = () => { if (document.visibilityState === 'visible') void reload(); };
    void reload();
    const interval = window.setInterval(refreshVisible, 30000);
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      pending.current?.abort();
      pending.current = null;
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [reload]);

  const batches = useMemo(() => (state.batches || []).filter(({ archivedAt, retired }) => !archivedAt && !retired),
    [state.batches]);
  const linkedBatch = requestedPlacement && batches.find(({ deployments }) =>
    deployments.some(({ request_id }) => String(request_id) === requestedPlacement));
  const batch = linkedBatch || batches.find(({ key }) => key === selectedKey) || batches[0] || null;
  if (linkedBatch && linkedBatch.key !== selectedKey) setSelectedKey(linkedBatch.key);

  useEffect(() => {
    try {
      if (selectedKey) localStorage.setItem(storageKey, selectedKey);
    } catch { /* storage unavailable */ }
  }, [selectedKey, storageKey]);

  function selectBatch(key) {
    setSelectedKey(key);
    if (scoped && (params.has('batch') || params.has('institution'))) {
      const next = new URLSearchParams(params);
      next.delete('batch');
      next.delete('institution');
      setParams(next, { replace: true });
    }
  }

  async function changeArchive(action, year, keys) {
    const { batches } = await changeTeacherBatchArchive(action, year, keys);
    pending.current?.abort();
    pending.current = null;
    setState({ batches, error: '' });
  }

  const linkError = state.batches && requestedPlacement && !linkedBatch
    ? 'This deployment is archived or no longer assigned to you.' : '';
  return <TeacherBatchContext.Provider value={{
    batches, archiveBatches: state.batches, batch, batchId: batch?.deployments[0]?.request_id ?? null,
    requestedPlacement: linkedBatch ? requestedPlacement : null,
    selectBatch, changeArchive, loading: !state.batches && !state.error, error: state.error, linkError, reload,
  }}>{children}</TeacherBatchContext.Provider>;
}
