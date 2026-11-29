import { useSearchParams } from 'react-router-dom';
import PlacementTransfers from '../PlacementTransfers';
import styles from '../PartnerDeployments.module.css';

export default function CoordinatorReassignments() {
  const [params, setParams] = useSearchParams();
  const requestId = params.get('request');
  const deploymentId = params.get('deployment');

  return <main className={`${styles.page} ${styles.coordinatorPage}`}>
    <header className={styles.header}>
      <div>
        <h1>Student Reassignments</h1>
        <p>Review transfer requests, select a receiving placement, and finalize approved transfers.</p>
      </div>
    </header>
    <PlacementTransfers key={params.toString()} role="coordinator" deploymentId={deploymentId} requestId={requestId}
      onClearFilter={() => setParams({})} />
  </main>;
}
