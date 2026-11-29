import { useState } from 'react';
import { Award, Building2, CalendarDays, Check, Clock3, Download, Hash, RefreshCw } from 'lucide-react';
import { downloadMyCertificate } from '../../../api/studentApi';
import styles from './Certifications.module.css';

const dateFormat = new Intl.DateTimeFormat('en-PH', { dateStyle: 'long', timeZone: 'UTC' });

export default function Certifications({ certificate, onRefresh }) {
  const { id, issued, forced, certificate_number: number, completion_date: date, partner_institution_name: partner } = certificate;
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState('');
  const [changed, setChanged] = useState(false);
  const StatusIcon = issued ? Check : Clock3;
  const status = forced ? 'exception' : issued ? 'issued' : 'pending';

  async function refreshStatus() {
    setRefreshing(true);
    try {
      if (await onRefresh()) {
        setChanged(false);
        setMessage('');
      }
    } finally {
      setRefreshing(false);
    }
  }

  async function handleDownload() {
    setBusy(true);
    setMessage('');
    try {
      const { blob, filename } = await downloadMyCertificate(id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setMessage(err.message);
      if ([403, 404, 409].includes(err.status)) setChanged(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1>Certifications</h1>
        <p>Check the status of your work immersion certificate and download it when it’s ready.</p>
      </header>

      <section className={styles.card} aria-labelledby="completion-certificate-title">
        <div className={styles.artwork} aria-hidden="true">
          <div className={styles.paper}>
            <span className={styles.paperLine} />
            <span className={styles.paperLine} />
            <Award className={styles.seal} size={31} strokeWidth={1.6} />
          </div>
        </div>
        <div className={styles.content}>
          <span className={styles.status} data-status={status} role="status">
            <StatusIcon size={15} aria-hidden="true" />
            {forced ? 'Issued by exception' : issued ? 'Issued' : 'Awaiting issuance'}
          </span>
          <h2 id="completion-certificate-title">Certificate of Completion</h2>
          <p className={styles.description}>{forced ? 'Your supervisor issued this certificate by exception.' : issued
            ? 'Save a copy for your records.'
            : 'Your supervisor issues the certificate after you meet the immersion requirements.'}</p>
          {issued && number && (
            <dl className={styles.metadata}>
              <div><dt><Hash size={15} aria-hidden="true" /> Certificate number</dt><dd>{number}</dd></div>
              {date && (
                <div><dt><CalendarDays size={15} aria-hidden="true" /> Certificate date</dt>
                  <dd><time dateTime={date}>{dateFormat.format(new Date(date))}</time></dd>
                </div>
              )}
              {partner && <div><dt><Building2 size={15} aria-hidden="true" /> Partner institution</dt><dd>{partner}</dd></div>}
            </dl>
          )}
          {message && <p className={styles.error} role="alert">{message}</p>}
          <div className={styles.actions}>
            {issued && !changed ? (
              <button type="button" className={styles.download} disabled={busy} onClick={handleDownload}>
                <Download size={17} aria-hidden="true" />
                {busy ? 'Preparing PDF…' : 'Download PDF'}
              </button>
            ) : (
              <button type="button" className={styles.refresh} disabled={refreshing} onClick={refreshStatus}>
                <RefreshCw size={16} aria-hidden="true" />
                {refreshing ? 'Checking certificate status…' : 'Check certificate status'}
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
