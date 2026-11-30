import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BadgeCheck,
  Ban,
  Briefcase,
  Building2,
  CalendarDays,
  CircleCheck,
  Clock3,
  GraduationCap,
  Mail,
  MapPin,
  Phone,
  School,
  Send,
  UserCog,
  X,
} from 'lucide-react';
import { getUserProfile } from '../../api/adminApi';
import styles from './UserProfileModal.module.css';

const ROLE_META = {
  student: { label: 'Student', icon: GraduationCap, accent: '#8b1e2d' },
  teacher: { label: 'Teacher', icon: School, accent: '#37568c' },
  supervisor: { label: 'Supervisor', icon: Briefcase, accent: '#b45309' },
  coordinator: { label: 'Coordinator', icon: UserCog, accent: '#be8c3f' },
  admin: { label: 'Administrator', icon: BadgeCheck, accent: '#8b1e2d' },
};

const STATUS_META = {
  approved: { label: 'Active', tone: 'approved' },
  active: { label: 'Active', tone: 'approved' },
  pending: { label: 'Waiting for approval', tone: 'pending' },
  pending_activation: { label: 'Needs to set password', tone: 'pending' },
  disapproved: { label: 'Inactive', tone: 'disapproved' },
  archived: { label: 'Archived', tone: 'disapproved' },
};

// Field labels differ per role, so each role gets its own readable name.
const ROLE_FIELDS = {
  student: [
    { key: 'student_number', label: 'Student number' },
    { key: 'grade_level', label: 'Grade level' },
    { key: 'section', label: 'Section' },
    { key: 'track_strand', label: 'Track & strand' },
    { key: 'school', label: 'School', icon: School },
    { key: 'gender', label: 'Gender' },
    { key: 'birthdate', label: 'Birthdate', type: 'date' },
    { key: 'home_address', label: 'Home address', icon: MapPin },
    { key: 'preferred_industry', label: 'Preferred industry' },
    { key: 'preferred_company', label: 'Preferred company' },
    { key: 'career_goal', label: 'Career goal' },
    { key: 'guardian_name', label: 'Guardian' },
    { key: 'guardian_relationship', label: 'Guardian relationship' },
    { key: 'guardian_contact', label: 'Guardian contact', icon: Phone },
    { key: 'emergency_contact', label: 'Emergency contact' },
    { key: 'emergency_contact_number', label: 'Emergency number', icon: Phone },
  ],
  teacher: [
    { key: 'employee_id', label: 'Employee ID' },
    { key: 'designation', label: 'Designation' },
    { key: 'department', label: 'Department', icon: Building2 },
    { key: 'school', label: 'School', icon: School },
  ],
  supervisor: [
    { key: 'employee_id', label: 'Employee ID' },
    { key: 'company_name', label: 'Company', icon: Building2 },
    { key: 'designation', label: 'Designation' },
    { key: 'department', label: 'Department' },
    { key: 'company_address', label: 'Company address', icon: MapPin },
  ],
  coordinator: [
    { key: 'employee_id', label: 'Employee ID' },
    { key: 'designation', label: 'Designation' },
    { key: 'department', label: 'Department', icon: Building2 },
    { key: 'school', label: 'School', icon: School },
  ],
  admin: [
    { key: 'employee_id', label: 'Employee ID' },
    { key: 'department', label: 'Department', icon: Building2 },
  ],
};

const formatDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};

export default function UserProfileModal({ user, revision, covered, readOnly, onClose, onAction }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const requestKey = `${user.id}:${revision}:${attempt}`;
  const current = result?.key === requestKey ? result : null;
  const loading = !current;

  useEffect(() => {
    let mounted = true;
    getUserProfile(user.id).then(
      ({ user: profile }) => {
        if (mounted) setResult({ key: requestKey, profile });
      },
      () => {
        if (mounted) setResult({ key: requestKey, error: 'Could not load this profile.' });
      },
    );
    return () => { mounted = false; };
  }, [user.id, requestKey]);

  // Lets Escape close the dialog, matching the other admin modals.
  useEffect(() => {
    if (covered) return;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [covered, onClose]);

  const p = current?.profile || user;
  const details = p.profile || {};
  const meta = ROLE_META[p.role] || { label: p.role || 'User', icon: BadgeCheck, accent: '#8b1e2d' };
  const RoleIcon = meta.icon;
  const archived = Boolean(p.admin_archived_at);
  const status = STATUS_META[archived ? 'archived' : p.status] || { label: p.status || 'Unknown', tone: 'pending' };
  const awaitingActivation = ['student', 'supervisor'].includes(p.role) && p.status === 'pending_activation';
  const active = ['approved', 'active'].includes(p.status);
  const isStaff = ['teacher', 'coordinator'].includes(p.role);
  const canResend = awaitingActivation || (active && !isStaff && p.role !== 'admin');
  const canManage = Boolean(current?.profile) && !archived && !readOnly;
  const canDeactivate = active || p.status === 'pending_activation';

  const fullName = `${p.first_name || ''} ${p.last_name || ''}`.trim() || p.email || 'User';
  const initials = fullName
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('');

  // Only show profile rows that actually carry a value, so the card stays short.
  const detailsToShow = (ROLE_FIELDS[p.role] || []).filter(({ key }) => {
    const value = details[key];
    return value !== null && value !== undefined && String(value).trim() !== '';
  });

  const photo = details.photo_url || p.photo_url;
  const joined = formatDate(p.created_at);
  const updated = formatDate(p.updated_at);

  return (
    <div
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-title"
      inert={covered}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className={styles.modal}>
        <div className={styles.topBar} style={{ '--accent': meta.accent }} aria-hidden="true" />

        <div className={styles.header}>
          <div className={styles.identity}>
            {photo ? (
              <img className={styles.avatar} src={photo} alt="" />
            ) : (
              <span className={styles.avatar} style={{ '--accent': meta.accent }} aria-hidden="true">
                {initials || <RoleIcon size={22} strokeWidth={1.9} />}
              </span>
            )}
            <div className={styles.identityCopy}>
              <p className={styles.eyebrow}>USER PROFILE</p>
              <h2 id="profile-title" className={styles.name}>{fullName}</h2>
              <div className={styles.badges}>
                <span className={styles.roleBadge} style={{ '--accent': meta.accent }}>
                  <RoleIcon size={13} strokeWidth={2} />
                  {meta.label}
                </span>
                <span className={`${styles.statusBadge} ${styles[status.tone]}`}>
                  {status.tone === 'approved' ? <CircleCheck size={13} strokeWidth={2} /> : <Clock3 size={13} strokeWidth={2} />}
                  {status.label}
                </span>
              </div>
            </div>
          </div>

          <button type="button" className={styles.closeBtn} onClick={onClose} aria-label="Close" autoFocus>
            <X size={18} strokeWidth={2} />
          </button>
        </div>

        {loading ? (
          <div className={styles.loading} role="status">
            <span className={styles.spinner} aria-hidden="true" />
            Loading profile…
          </div>
        ) : current.error ? (
          <div className={styles.loading}>
            <span role="alert">{current.error}</span>
            <button type="button" className={styles.secondaryBtn} onClick={() => setAttempt((value) => value + 1)}>
              Retry
            </button>
          </div>
        ) : (
          <div className={styles.body}>
            <section className={styles.section}>
              <h3 className={styles.sectionTitle}>Account</h3>
              <div className={styles.grid}>
                <InfoCell icon={Mail} label="Email" value={p.email} />
                <InfoCell icon={Phone} label="Phone" value={p.phone || 'Not provided'} muted={!p.phone} />
                <InfoCell icon={BadgeCheck} label="Identifier" value={p.identifier || '—'} muted={!p.identifier} />
                <InfoCell icon={CalendarDays} label="Joined" value={joined || '—'} muted={!joined} />
              </div>
            </section>

            {detailsToShow.length > 0 ? (
              <section className={styles.section}>
                <h3 className={styles.sectionTitle}>{meta.label} details</h3>
                <div className={styles.grid}>
                  {detailsToShow.map(({ key, label, icon: FieldIcon, type }) => {
                    const raw = details[key];
                    const text = type === 'date' ? formatDate(raw) || '—' : String(raw);
                    return <InfoCell key={key} icon={FieldIcon} label={label} value={text} />;
                  })}
                </div>
              </section>
            ) : null}

            <p className={styles.updatedNote}>
              Last updated {updated || '—'}
            </p>
          </div>
        )}

        <div className={styles.actions}>
          {canManage && (
            <button
              type="button"
              className={canDeactivate ? styles.dangerBtn : styles.primaryBtn}
              onClick={() => onAction(p, canDeactivate ? 'disapproved' : 'approved')}
            >
              {canDeactivate ? <Ban size={16} strokeWidth={2} /> : <CircleCheck size={16} strokeWidth={2} />}
              {canDeactivate ? 'Deactivate account' : 'Activate account'}
            </button>
          )}
          {canManage && canResend && (
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => onAction(p, awaitingActivation ? 'resend' : 'resend-email')}
            >
              <Send size={16} strokeWidth={2} />
              {awaitingActivation ? 'Resend sign-in email' : 'Resend approval email'}
            </button>
          )}
          {canManage && isStaff && p.status === 'pending_activation' && (
            <Link className={styles.secondaryBtn} to="/dashboard/admin/upload-users" state={{ resendEmail: p.email }}>
              <Send size={16} aria-hidden="true" /> Find in Upload Users
            </Link>
          )}
          <button type="button" className={styles.secondaryBtn} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

// One labelled value with an optional leading icon.
function InfoCell({ icon: Icon, label, value, muted }) {
  return (
    <div className={styles.cell}>
      <span className={styles.cellLabel}>
        {Icon ? <Icon size={13} strokeWidth={2} aria-hidden="true" /> : null}
        {label}
      </span>
      <span className={`${styles.cellValue} ${muted ? styles.cellValueMuted : ''}`}>{value || '—'}</span>
    </div>
  );
}
