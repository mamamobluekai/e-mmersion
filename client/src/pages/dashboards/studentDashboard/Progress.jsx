import { Link } from 'react-router-dom';
import { ArrowRight, Award, ClipboardCheck, MessageSquare } from 'lucide-react';
import styles from './Progress.module.css';

export default function Progress({ journey }) {
  const { requirements, hours, attendance, documentation, evaluation, certificate, percent, stages } = journey;
  const expectedDocumentation = journey.expectedDocumentation ?? documentation;
  const complete = stages.post === 'completed';
  const overall = Math.min(100, Math.max(0, Number(percent) || 0));
  const tasks = [
    {
      path: 'evaluation', label: 'Supervisor’s Evaluation', Icon: ClipboardCheck,
      status: evaluation.available ? 'Available' : 'Awaiting supervisor evaluation', ready: evaluation.available,
    },
    {
      path: 'evaluate-partner', label: 'Evaluate Partner Institution', Icon: MessageSquare,
      status: 'Rate your workplace and supervisor',
    },
    {
      path: 'certifications', label: 'Certificate of Completion', Icon: Award,
      status: certificate.issued ? 'Ready to download' : 'Awaiting issuance', ready: certificate.issued,
    },
  ];
  const totals = [
    ['Required', hours.required],
    ['Recorded', hours.recorded],
    ['Credited', hours.credited],
  ];
  const breakdown = [
    ['Requirements', `${requirements.approved} of ${requirements.total} approved`],
    ['Attendance', `${attendance.completed} of ${attendance.total} days`],
    ['Daily documentation', `${expectedDocumentation.completed} of ${expectedDocumentation.total} entries reviewed`],
  ];

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1>Post-Immersion</h1>
        <p>Review your immersion progress, share feedback, and check your certificate.</p>
      </header>

      <section className={styles.summary} aria-labelledby="post-progress-title">
        <div className={styles.summaryHeading}>
          <div>
            <h2 id="post-progress-title">Immersion Progress Report</h2>
            <p>{complete ? 'Work immersion complete' : 'Workdays complete · Awaiting final evaluation'}</p>
          </div>
          <strong>{overall}%</strong>
        </div>
        <progress className={styles.progress} max="100" value={overall} aria-label="Overall immersion progress" />
        <h3>Immersion hours</h3>
        <dl className={styles.hours}>
          {totals.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>{value} <span>hrs</span></dd></div>
          ))}
        </dl>
        <p className={styles.hourNote}>{hours.recordedOnly
          ? 'Credited hours come from your recorded Time In and Time Out.'
          : 'Credited hours follow the schedule for each validated attendance day.'}</p>
      </section>

      <div className={styles.columns}>
        <section className={styles.card} aria-labelledby="post-breakdown-title">
          <h2 id="post-breakdown-title">Completion breakdown</h2>
          <dl className={styles.breakdown}>
            {breakdown.map(([label, value]) => (
              <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
            ))}
          </dl>
        </section>

        <section className={styles.card} aria-labelledby="post-next-title">
          <h2 id="post-next-title">Next steps</h2>
          <ul className={styles.tasks}>
            {tasks.map(({ path, label, Icon, status, ready }) => (
              <li key={path}>
                <Link to={path} className={styles.task}>
                  <Icon className={styles.taskIcon} size={19} aria-hidden="true" />
                  <span><strong>{label}</strong><span className={ready ? styles.ready : undefined}>{status}</span></span>
                  <ArrowRight size={17} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
