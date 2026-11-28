import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getAccountProblemReportStats, getSupportReportStats } from '../../../api/adminApi';
import AccountProblems from './AccountProblems';
import SupportManagement from './SupportManagement';
import archived from './ArchivedPeriods.module.css';
import monitoring from './ImmersionMonitoring.module.css';
import styles from './SupportManagement.module.css';

export default function SupportInbox() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'account' ? 'account' : 'tickets';
  const status = params.get('status');
  const [summary, setSummary] = useState(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let current = true;
    Promise.allSettled([getAccountProblemReportStats(), getSupportReportStats()]).then(([account, tickets]) => {
      if (!current) return;
      setSummary({
        account: account.status === 'fulfilled' ? account.value.open : null,
        tickets: tickets.status === 'fulfilled' ? tickets.value : null,
      });
    });
    return () => { current = false; };
  }, [revision]);

  function refreshCounts() {
    setRevision((previous) => previous + 1);
  }

  function changeStatus(next) {
    setParams({ tab, status: next });
  }

  const ticketCount = summary?.tickets ? summary.tickets.pending + summary.tickets.in_progress : null;
  const countsFailed = summary && (summary.account == null || summary.tickets == null);

  return (
    <>
      <header className={`${archived.page} ${archived.pageHeader}`} aria-labelledby="support-inbox-title">
        <div className={monitoring.headerCopy}>
          <h1 id="support-inbox-title">Support Inbox</h1>
          <p>Review teacher reports about student accounts and support tickets submitted through the help form.</p>
        </div>
      </header>
      <div className={styles.page}>
        <nav className={styles.inboxTabs} aria-label="Support inbox">
          <Link to="?tab=tickets" aria-current={tab === 'tickets' ? 'page' : undefined}>
            Support Tickets
            {ticketCount != null && <span>{ticketCount} open</span>}
          </Link>
          <Link to="?tab=account" aria-current={tab === 'account' ? 'page' : undefined}>
            Account Reports
            {summary?.account != null && <span>{summary.account} open</span>}
          </Link>
        </nav>
        {countsFailed && (
          <p className={styles.errorMsg} role="status">
            Some inbox counts could not be loaded.{' '}
            <button type="button" className={styles.pageBtn} onClick={refreshCounts}>Retry counts</button>
          </p>
        )}
        {tab === 'account'
          ? <AccountProblems status={status} onStatusChange={changeStatus} onChanged={refreshCounts} />
          : <SupportManagement status={status} stats={summary?.tickets} onStatusChange={changeStatus} onChanged={refreshCounts} />}
      </div>
    </>
  );
}
