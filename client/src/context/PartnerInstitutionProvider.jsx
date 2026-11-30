import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTeacherBatch } from '../hooks/useTeacherBatch';
import { PartnerInstitutionContext } from './partnerInstitutionContext';

export function PartnerInstitutionProvider({ children }) {
  const { batch, requestedPlacement, loading, error, reload } = useTeacherBatch();
  const [params, setParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState(null);
  const requestedInstitution = params.get('institution');
  const institutions = useMemo(() => {
    const groups = new Map();
    for (const deployment of batch?.deployments || []) {
      const id = deployment.partner_institution_id;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(deployment);
    }
    return [...groups].map(([id, deployments]) => ({
      id,
      name: deployments[0].partner_name,
      supervisor_name: [...new Set(deployments.map(({ supervisor_name }) => supervisor_name).filter(Boolean))].join(', '),
      deployment_start: deployments.map(({ confirmed_schedule }) => confirmed_schedule?.start).filter(Boolean).sort()[0],
      deployment_end: deployments.map(({ confirmed_schedule }) => confirmed_schedule?.end).filter(Boolean).sort().at(-1),
      deployments,
      batchIds: deployments.map(({ request_id }) => request_id),
      requestIds: new Set(deployments.map(({ partner_request_id }) => partner_request_id)),
    }));
  }, [batch]);

  const linkedInstitution = institutions.find(({ batchIds }) =>
    batchIds.some((id) => String(id) === requestedPlacement));
  const requested = institutions.find(({ id }) => String(id) === requestedInstitution);
  const remembered = institutions.find(({ id }) => id === selectedId);
  const fallback = remembered || institutions[0] || null;
  const invalidInstitution = Boolean(batch && requestedInstitution !== null && !requested && !linkedInstitution);
  const institution = invalidInstitution ? null : linkedInstitution || requested || fallback;
  const linkedId = (linkedInstitution || requested)?.id;
  if (linkedId && linkedId !== selectedId) setSelectedId(linkedId);

  function selectInstitution(id) {
    setSelectedId(Number(id));
    if (params.has('institution') || params.has('batch')) {
      const next = new URLSearchParams(params);
      next.delete('institution');
      next.delete('batch');
      setParams(next, { replace: true });
    }
  }

  return <PartnerInstitutionContext.Provider value={{
    institutions, institution, institutionId: institution?.id ?? null, institutionName: institution?.name ?? '',
    selectInstitution, loading,
    error: invalidInstitution ? 'This partner institution is outside the selected batch.' : batch ? '' : error,
    reload: invalidInstitution ? () => selectInstitution(fallback?.id) : reload,
  }}>{children}</PartnerInstitutionContext.Provider>;
}
