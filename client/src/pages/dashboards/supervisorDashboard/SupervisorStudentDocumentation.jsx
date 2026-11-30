import { useEffect, useState } from 'react';
import { getSupervisorPartnerInstitutions } from '../../../api/supervisorApi';
import { StudentDocumentation } from '../teacherDashboard/TeacherStudentDocumentation';
import styles from '../teacherDashboard/TeacherStudentDocumentation.module.css';

function BatchDocumentation({ deployments }) {
  const [selectedId, setSelectedId] = useState(null);
  const deployment = deployments.find(({ request_id }) => request_id === selectedId) ?? deployments[0];
  const picker = deployments.length > 1 && <label className={styles.institutionPicker}>
    Deployment
    <select value={deployment.request_id} onChange={(event) => setSelectedId(Number(event.target.value))}>
      {deployments.map(({ request_id, batch_label }) => <option key={request_id} value={request_id}>{batch_label}</option>)}
    </select>
  </label>;
  return <StudentDocumentation key={deployment.request_id} institutionId={deployment.partner_institution_id}
    batchId={deployment.request_id} scopePicker={picker} readOnly />;
}

export default function SupervisorStudentDocumentation({ scope }) {
  return scope ? <BatchDocumentation deployments={scope.deployments} /> : <InstitutionDocumentation />;
}

function InstitutionDocumentation() {
  const [institutions, setInstitutions] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const request = new AbortController();
    getSupervisorPartnerInstitutions(request.signal)
      .then(({ institutions: assigned }) => {
        if (!request.signal.aborted) setInstitutions(assigned || []);
      })
      .catch((err) => {
        if (!request.signal.aborted) setError(err.message || 'Could not load your partner institutions.');
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, []);

  const institutionId = selectedId ?? institutions[0]?.id;
  const picker = institutions.length > 1 && (
    <label className={styles.institutionPicker}>
      Partner institution
      <select value={institutionId} onChange={(event) => setSelectedId(Number(event.target.value))}>
        {institutions.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  );

  return (
    <StudentDocumentation
      key={institutionId}
      institutionId={institutionId}
      scopeLoading={loading}
      scopeError={error}
      scopePicker={picker}
      readOnly
    />
  );
}
