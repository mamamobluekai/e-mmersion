import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { getMyPartnerInstitutions } from '../api/teacherApi';
import { PartnerInstitutionContext } from './partnerInstitutionContext';

export const PARTNER_INSTITUTION_STORAGE_KEY = 'wim-teacher-partner-id';

export function PartnerInstitutionProvider({ children }) {
  const { token } = useAuth();
  const [params, setParams] = useSearchParams();
  const requestedInstitution = params.get('institution');
  const hasDeploymentFilter = params.has('batch');
  const [institutions, setInstitutions] = useState([]);
  const [selectedId, setSelectedId] = useState(() => {
    try {
      const raw = localStorage.getItem(PARTNER_INSTITUTION_STORAGE_KEY);
      return raw ? Number(raw) : null;
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const pending = useRef(null);

  const load = useCallback(async () => {
    pending.current?.abort();
    if (!token) {
      setInstitutions([]);
      setSelectedId(null);
      setLoading(false);
      return;
    }
    const request = new AbortController();
    pending.current = request;
    try {
      const res = await getMyPartnerInstitutions(token, request.signal);
      if (request.signal.aborted) return;
      const list = res?.institutions || [];
      setInstitutions(list);
      setError(null);
      setSelectedId((prev) => {
        if (prev && list.some((i) => Number(i.id) === Number(prev))) return prev;
        return list.length ? Number(list[0].id) : null;
      });
    } catch (err) {
      if (request.signal.aborted) return;
      setError(err.response?.data?.error || 'Could not load your assigned partner institutions.');
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    load();
    return () => pending.current?.abort();
  }, [load]);

  useEffect(() => {
    if (requestedInstitution && institutions.some(({ id }) => String(id) === requestedInstitution)) {
      setSelectedId(Number(requestedInstitution));
      try { localStorage.setItem(PARTNER_INSTITUTION_STORAGE_KEY, requestedInstitution); } catch { /* storage unavailable */ }
    }
  }, [institutions, requestedInstitution]);

  const selectInstitution = useCallback((id) => {
    const next = id ? Number(id) : null;
    if (String(next) !== String(requestedInstitution ?? selectedId) && (requestedInstitution !== null || hasDeploymentFilter)) {
      setParams((current) => {
        const changed = new URLSearchParams(current);
        changed.delete('institution');
        changed.delete('batch');
        return changed;
      }, { replace: true });
    }
    setSelectedId(next);
    try {
      if (next) localStorage.setItem(PARTNER_INSTITUTION_STORAGE_KEY, String(next));
      else localStorage.removeItem(PARTNER_INSTITUTION_STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }, [requestedInstitution, selectedId, hasDeploymentFilter, setParams]);

  useEffect(() => {
    const handleStorage = (event) => {
      if (event.key !== PARTNER_INSTITUTION_STORAGE_KEY) return;
      const next = event.newValue ? Number(event.newValue) : null;
      setSelectedId(next);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const value = useMemo(() => {
    const institution = institutions.find((i) => String(i.id) === String(requestedInstitution ?? selectedId)) || null;
    return {
      institutions,
      institution,
      institutionId: institution?.id || null,
      institutionName: institution?.name || '',
      selectedId,
      selectInstitution,
      loading,
      error: error || (!loading && requestedInstitution !== null && !institution ? 'This partner institution is not assigned to you.' : null),
      reload: !loading && requestedInstitution !== null && !institution && !error
        ? () => selectInstitution(selectedId) : load,
    };
  }, [institutions, selectedId, requestedInstitution, selectInstitution, loading, error, load]);

  return <PartnerInstitutionContext.Provider value={value}>{children}</PartnerInstitutionContext.Provider>;
}
