import { useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import styles from './SupervisorCalendar.module.css';

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const statuses = {
  complete: { label: 'Completed', explanation: 'Every scheduled student completed attendance for this day.' },
  active: { label: 'In progress', explanation: 'At least one student is still checked in today.' },
  upcoming: { label: 'Upcoming', explanation: 'Students are scheduled for a future date or are waiting to check in today.' },
  partial: { label: 'Partly completed' },
  absent: { label: 'No completed attendance' },
  missed: { label: 'No attendance recorded' },
};
const visibleStatuses = ['complete', 'active', 'upcoming'];

function dateKey(year, month, day) {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function describeDay(day, date, today) {
  if (!day) return 'No work scheduled';
  if (date > today) return `${day.scheduled} scheduled`;
  return `${day.completed} of ${day.scheduled} completed${day.checkedIn ? `, ${day.checkedIn} still checked in` : ''}`;
}

function dayState(day, date, today) {
  if (!day) return 'dayRest';
  if (date > today || (date === today && !day.recorded)) return 'upcoming';
  if (day.completed === day.scheduled) return 'complete';
  if (date === today && day.checkedIn) return 'active';
  if (day.completed) return 'partial';
  return day.recorded ? 'absent' : 'missed';
}

export default function SupervisorCalendar({ dashboard, useDeploymentDates }) {
  const { today, batches } = dashboard;
  const [batchId, setBatchId] = useState(null);
  const [selectedDate, setSelectedDate] = useState(null);
  const [selectedStatus, setSelectedStatus] = useState(null);
  const batch = batches.find((item) => item.id === batchId) || batches.find((item) => item.days[today]) || batches[0];
  const scheduledDates = Object.keys(batch?.days ?? {}).sort();
  const deploymentDate = scheduledDates.find((date) => date >= today) ?? scheduledDates.at(-1);
  const selectedKey = selectedDate || (useDeploymentDates && deploymentDate) || today;
  const [year, month] = selectedKey.split('-').map(Number);
  const monthIndex = month - 1;
  const first = new Date(year, monthIndex, 1);
  const leading = (first.getDay() + 6) % 7;
  const total = new Date(year, month, 0).getDate();
  const cells = Array.from({ length: Math.ceil((leading + total) / 7) * 7 }, (_, index) => index - leading + 1);
  const monthLabel = first.toLocaleDateString('en-PH', { month: 'long', year: 'numeric' });
  const formatDate = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-PH', {
    timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric',
  });
  const selectedDay = batch?.days[selectedKey];
  const selectedDayState = dayState(selectedDay, selectedKey, today);

  function moveMonth(delta) {
    const next = new Date(year, monthIndex + delta, 1);
    const firstKey = dateKey(next.getFullYear(), next.getMonth(), 1);
    setSelectedDate(scheduledDates.find((date) => date.startsWith(firstKey.slice(0, 7))) || firstKey);
  }

  return <section className={`${styles.card} ${styles.cardCompact}`} aria-labelledby="supervisor-calendar-title">
    <div className={styles.cardHeader}>
      <h2 className={styles.cardTitle} id="supervisor-calendar-title">Attendance calendar</h2>
    </div>
    {!batch ? <div className={styles.emptyState}><CalendarDays size={22} /><p>No approved deployments yet.</p></div> : <>
      {batches.length > 1 && <label className={styles.batchPicker}>
        Deployment
        <select value={batch.id} onChange={(event) => {
          setBatchId(Number(event.target.value));
          setSelectedDate(null);
        }}>
          {batches.map((item) => <option key={item.id} value={item.id}>{item.partner_name} · {item.label}</option>)}
        </select>
      </label>}
      <div className={styles.cardHeader}>
        <h3 className={styles.cardTitle}>{monthLabel}</h3>
        <div className={styles.calendarNav}>
          <button type="button" onClick={() => moveMonth(-1)} aria-label="Previous month"><ChevronLeft size={17} /></button>
          <button type="button" className={styles.todayButton} onClick={() => setSelectedDate(today)}>Today</button>
          <button type="button" onClick={() => moveMonth(1)} aria-label="Next month"><ChevronRight size={17} /></button>
        </div>
      </div>
      <div className={styles.weekdayRow} aria-hidden="true">
        {weekdays.map((day) => <span key={day} className={styles.weekdayLabel}>{day}</span>)}
      </div>
      <div className={styles.calendarGrid} role="group" aria-label={monthLabel}>
        {cells.map((day, index) => {
          if (day < 1 || day > total) return <div key={index} className={styles.dayBlank} aria-hidden="true" />;
          const date = dateKey(year, monthIndex, day);
          const entry = batch.days[date];
          const detail = describeDay(entry, date, today);
          return <button key={index} type="button" onClick={() => setSelectedDate(date)} title={detail}
            aria-label={`${formatDate(date)} — ${detail}`} aria-pressed={date === selectedKey}
            className={[styles.dayCell, styles[dayState(entry, date, today)], date === today && styles.dayToday,
              date === selectedKey && styles.daySelected].filter(Boolean).join(' ')}>
            <span className={styles.dayNumber}>{day}</span>
            {entry && <span className={styles.dayMarker} aria-hidden="true" />}
          </button>;
        })}
      </div>
      <div className={styles.legend} role="group" aria-label="Calendar statuses">
        {visibleStatuses.map((state) => <button key={state} type="button" className={styles.legendItem}
          aria-expanded={selectedStatus === state} aria-controls="calendar-status-explanation"
          onClick={() => setSelectedStatus(selectedStatus === state ? null : state)}>
          <span className={`${styles.legendSwatch} ${styles[`swatch${state}`]}`} aria-hidden="true" />{statuses[state].label}
        </button>)}
      </div>
      <div id="calendar-status-explanation" aria-live="polite">
        {selectedStatus && <p className={styles.statusExplanation}>{statuses[selectedStatus].explanation}</p>}
      </div>
      <p className={styles.daySummary} aria-live="polite"><strong>{formatDate(selectedKey)}</strong>
        {[statuses[selectedDayState]?.label, describeDay(selectedDay, selectedKey, today)].filter(Boolean).join(' · ')}
      </p>
    </>}
  </section>;
}
