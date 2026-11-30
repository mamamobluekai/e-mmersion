import { useEffect, useState } from 'react';
import { Building2, CalendarDays, ChevronDown, Clock3, Mail, MapPin } from 'lucide-react';
import { getMyPlacementInfo } from '../../../api/studentApi';
import InstitutionCover from '../../../components/shared/InstitutionCover';
import PlacementTransfers from '../PlacementTransfers';
import styles from './PlacementStatus.module.css';

const dateLabel = new Intl.DateTimeFormat('en-PH', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila',
});

function formatDate(value) {
  const date = value && new Date(value);
  return date && !Number.isNaN(date.getTime()) ? dateLabel.format(date) : 'To be scheduled';
}

function PlacementOverview({ placement }) {
  const dates = placement.attendance_dates ?? [];
  const makeupDates = new Set(placement.makeup_dates);
  const windows = placement.attendance_windows;
  const shifts = [
    { label: 'Time in', open: windows?.time_in_open, close: windows?.time_in_close },
    { label: 'Time out', open: windows?.time_out_open, close: windows?.time_out_close },
  ].filter(({ open, close }) => open && close);

  return (
    <section className={styles.card} aria-labelledby="placement-workplace">
      <InstitutionCover url={placement.cover_photo_url} />
      <div className={styles.workplaceHeader}>
        <span className={styles.iconTile}><Building2 size={22} aria-hidden="true" /></span>
        <div>
          <h2 id="placement-workplace">{placement.company_name || 'Assigned workplace'}</h2>
          {placement.batch_label && <p>{placement.batch_label}</p>}
        </div>
        <span className={styles.badge} data-status={placement.status}>{placement.status}</span>
      </div>
      {placement.company_address && <p className={styles.address}><MapPin size={17} aria-hidden="true" />{placement.company_address}</p>}

      <dl className={styles.facts}>
        <div><dt>Placement start</dt><dd>{formatDate(placement.start_date)}</dd></div>
        <div><dt>Last scheduled workday</dt><dd>{formatDate(placement.end_date)}</dd></div>
        <div><dt>Required hours</dt><dd>{placement.required_hours == null ? '—' : placement.required_hours}</dd></div>
      </dl>

      {placement.unscheduled_hours > 0 && <p className={styles.notice}>{placement.unscheduled_hours} hours still need to be scheduled.</p>}
      {placement.approval_date && <p className={styles.approval}>Supervisor accepted on {formatDate(placement.approval_date)}.</p>}

      <div className={styles.schedule}>
        <h3><CalendarDays size={18} aria-hidden="true" /> Work schedule</h3>
        {shifts.length > 0 && (
          <dl className={styles.shifts}>
            {shifts.map(({ label, open, close }) => (
              <div key={label}>
                <dt><Clock3 size={15} aria-hidden="true" />{label}</dt>
                <dd>{open}–{close}</dd>
              </div>
            ))}
          </dl>
        )}
        {dates.length > 0 ? (
          <details>
            <summary>View workdays ({dates.length}) <ChevronDown size={16} aria-hidden="true" /></summary>
            <ul>
              {dates.map((date) => (
                <li key={date}>
                  <time dateTime={date}>{formatDate(date)}</time>
                  {makeupDates.has(date) && <span>Make-up workday</span>}
                </li>
              ))}
            </ul>
          </details>
        ) : <p>Your scheduled workdays will appear here once they’re available.</p>}
      </div>

      {placement.instructions && <div className={styles.instructions}>
        <h3>Reporting instructions</h3>
        <p>{placement.instructions}</p>
      </div>}
    </section>
  );
}

function PlacementContacts({ placement }) {
  const contacts = [
    ...(placement.teachers ?? []).map((person) => ({ key: person.id, role: 'Teacher', person })),
    { key: 'supervisor', role: 'Workplace supervisor', person: placement.supervisor },
    { key: 'coordinator', role: 'Coordinator', person: placement.coordinator },
  ];

  return (
    <section className={styles.card} aria-labelledby="placement-contacts">
      <h2 id="placement-contacts">Placement contacts</h2>
      <ul className={styles.contacts}>
        {contacts.map(({ key, role, person }) => {
          const name = [person?.first_name, person?.last_name].filter(Boolean).join(' ');
          return (
            <li key={key}>
              <span>{role}</span>
              <strong>{name || 'Awaiting assignment'}</strong>
              {person?.department && <span>{person.department}</span>}
              {person?.email && <a href={'mailto:' + person.email}><Mail size={15} aria-hidden="true" />{person.email}</a>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function PlacementStatus() {
  const [data, setData] = useState(null);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function load() {
      if (pending) return;
      pending = true;
      try {
        const result = await getMyPlacementInfo(controller.signal);
        if (!Array.isArray(result.placements)) throw new Error('Could not load your placement.');
        if (!controller.signal.aborted) {
          setData(result);
          setError('');
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(err.message || 'Could not load your placement.');
      } finally {
        pending = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 30000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [loadAttempt]);

  const placements = data?.placements ?? [];
  const placement = placements.find(({ deployment_id }) => String(deployment_id) === selectedId)
    ?? placements.find(({ status }) => status === 'Ongoing') ?? placements[0];
  const assignment = data?.assignment;
  const waitingTitle = {
    pending: 'Waiting for supervisor approval',
    rejected: 'Placement declined',
    accepted: 'Accepted · Waiting for deployment',
  }[assignment?.status] ?? 'Waiting for an assigned placement';

  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <div>
          <h1>Immersion placement</h1>
          <p>Check where to report, when to attend, and who to contact.</p>
        </div>
        {placements.length > 1 && (
          <label className={styles.placementSelect}>
            View placement
            <select value={placement.deployment_id} onChange={(event) => setSelectedId(event.target.value)}>
              {placements.map(({ deployment_id, company_name, status }) => (
                <option key={deployment_id} value={deployment_id}>{company_name} · {status}</option>
              ))}
            </select>
          </label>
        )}
      </header>

      {loading && <p className={styles.card} role="status">Loading your placement…</p>}
      {error && <div className={styles.error} role="alert">
        <p>{error}</p>
        <button type="button" onClick={() => {
          setError('');
          if (!data) setLoading(true);
          setLoadAttempt((attempt) => attempt + 1);
        }}>Try again</button>
      </div>}

      {placement ? (
        <div className={`${styles.layout} ${styles.assignedLayout}`}>
          <div className={styles.transferPanel}><PlacementTransfers role="student" placement={placement} /></div>
          <div className={styles.overviewPanel}><PlacementOverview placement={placement} /></div>
          <div className={styles.contactsPanel}><PlacementContacts placement={placement} /></div>
        </div>
      ) : data && (
        <div className={styles.layout}>
          <section className={styles.card}>
            <InstitutionCover url={assignment?.cover_photo_url} />
            <h2>{waitingTitle}</h2>
            <p>{assignment?.partner_name ?? 'Your workplace and schedule will appear here when your coordinator deploys your batch.'}</p>
            {assignment?.rejection_reason && <p>{assignment.rejection_reason}</p>}
          </section>
          <PlacementTransfers role="student" />
        </div>
      )}
    </div>
  );
}
