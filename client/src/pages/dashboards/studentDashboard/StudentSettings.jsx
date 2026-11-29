import { Link } from 'react-router-dom';
import { ArrowLeft, BookOpen, ChevronRight, FileText, History, Info, ShieldCheck, SlidersHorizontal, UserRound } from 'lucide-react';
import styles from './StudentSettings.module.css';

const base = '/dashboard/student';
const groups = [
  {
    id: 'account',
    title: 'Account',
    items: [
      { path: 'settings/profile', label: 'Profile Information', description: 'View your account and student details.', Icon: UserRound },
      { path: 'settings/security', label: 'Account Security', description: 'Change your password and protect your account.', Icon: ShieldCheck },
      { path: 'settings/history', label: 'Activity History', description: 'Review your page visits and account activity.', Icon: History },
    ],
  },
  {
    id: 'preferences',
    title: 'Preferences',
    items: [
      { path: 'settings/additional', label: 'Additional Settings', description: 'Customize your theme and preferences.', Icon: SlidersHorizontal },
    ],
  },
  {
    id: 'help',
    title: 'Help and Information',
    items: [
      { path: 'guide', label: 'Guide', description: 'Find help using the student portal.', Icon: BookOpen },
      { path: 'about', label: 'About', description: 'Learn about the e-MMERSION system.', Icon: Info },
      { path: 'settings/terms', label: 'Terms and Agreement', description: 'Read the terms for using the student portal.', Icon: FileText },
    ],
  },
];

export default function StudentSettings() {
  return (
    <div className={styles.page}>
      <h1 className={styles.heading}>Settings</h1>

      <nav className={styles.groups} aria-label="Student settings">
        {groups.map(({ id, title, items }) => (
          <section key={id} aria-labelledby={`student-settings-${id}`}>
            <h2 className={styles.groupTitle} id={`student-settings-${id}`}>{title}</h2>
            <ul className={styles.list}>
              {items.map(({ path, label, description, Icon }) => (
                <li key={path}>
                  <Link className={styles.row} to={`${base}/${path}`}>
                    <span className={styles.icon} aria-hidden="true"><Icon size={19} /></span>
                    <span className={styles.copy}>
                      <span className={styles.label}>{label}</span>
                      <span className={styles.description}>{description}</span>
                    </span>
                    <ChevronRight className={styles.chevron} size={18} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
    </div>
  );
}

export function StudentSettingsBackButton({
  to = '/dashboard/student/settings',
  label = 'Back to Settings',
}) {
  return (
    <Link className={styles.backButton} to={to}>
      <ArrowLeft size={17} aria-hidden="true" />
      {label}
    </Link>
  );
}
