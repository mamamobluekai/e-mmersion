import { useEffect, useState, useCallback } from 'react';
import {
  getAdminSettings,
  getImmersionPeriods,
  createImmersionPeriod,
  updateImmersionPeriod,
  deleteImmersionPeriod,
  previewPeriodArchive,
  archiveImmersionPeriod,
} from '../../../api/adminApi';
import {
  Archive,
  CircleCheck,
  Pencil,
  Plus,
  Settings as SettingsIcon,
  TriangleAlert,
  Wrench,
  X,
} from 'lucide-react';
import { useToast } from '../../../components/admin/toastContext';
import ConfirmModal from '../../../components/admin/ConfirmModal';
import { setMaintenanceMode } from '../../../api/maintenanceApi';
import { useMaintenance } from '../../../context/maintenanceContextValue';
import { useTheme } from '../../../context/themeContextValue';
import styles from './Settings.module.css';

const SEMESTER_OPTIONS = ['1st Semester', '2nd Semester', 'Summer'];
const MANILA = 'Asia/Manila';
const dateOnlyFormatter = new Intl.DateTimeFormat('en-US', {
  year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC',
});
const maintenanceFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: MANILA, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
});
const currentManilaYear = () => Number(new Intl.DateTimeFormat('en', { timeZone: MANILA, year: 'numeric' }).format(new Date()));
const academicYear = (year) => `${year}-${year + 1}`;

function formatDate(date) {
  return date ? dateOnlyFormatter.format(new Date(date + 'T00:00:00Z')) : '';
}

function toManilaInput(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : maintenanceFormatter.format(date).replace(' ', 'T');
}

export default function SettingsPage() {
  const { showToast } = useToast();
  const { status: maintenance, report: reportMaintenance } = useMaintenance();
  const { theme, toggleTheme } = useTheme();
  const [maintenanceSaving, setMaintenanceSaving] = useState(false);
  const [maintenanceForm, setMaintenanceForm] = useState({ message: '', estimatedEnd: '' });
  const [maintenanceModal, setMaintenanceModal] = useState(false);
  const [loading, setLoading] = useState(true);
  // Only the fields the period editor uses as defaults are kept from settings.
  const [form, setForm] = useState({});

  const [periods, setPeriods] = useState([]);
  const [periodForm, setPeriodForm] = useState({
    period_name: '',
    academic_year: academicYear(currentManilaYear()),
    semester: '1st Semester',
    start_date: '',
    end_date: '',
    required_hours: 80,
    working_days: 'Mon,Tue,Wed,Thu,Fri',
    is_active: true,
  });
  const [periodEditing, setPeriodEditing] = useState(null);
  const [periodModal, setPeriodModal] = useState(false);
  const [periodSaving, setPeriodSaving] = useState(false);
  const [deletePeriodModal, setDeletePeriodModal] = useState({ open: false, id: null, name: '' });
  const [archiveModal, setArchiveModal] = useState({ open: false, period: null, preview: null, loading: false, error: '' });
  const [archiving, setArchiving] = useState(false);

  const loadSettings = useCallback(async () => {
    try {
      const data = await getAdminSettings();
      const s = data.settings || {};
      setForm({
        academic_year: s.academic_year || '',
        semester: s.semester || '',
        immersion_start_date: s.immersion_start_date || '',
        immersion_end_date: s.immersion_end_date || '',
        working_days: s.working_days || 'Mon,Tue,Wed,Thu,Fri',
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, [showToast]);

  const loadPeriods = useCallback(async () => {
    try {
      const data = await getImmersionPeriods();
      setPeriods(data.periods || []);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, [showToast]);

  useEffect(() => {
    const init = async () => {
      setLoading(true);
      await Promise.all([loadSettings(), loadPeriods()]);
      setLoading(false);
    };
    init();
  }, [loadSettings, loadPeriods]);

  const handlePeriodChange = (e) => {
    const { name, value, type, checked } = e.target;
    setPeriodForm((prev) => ({ ...prev, [name]: type === 'checkbox' ? checked : value }));
  };

  const openPeriodModal = (period = null) => {
    if (period) {
      setPeriodEditing(period.id);
      setPeriodForm({
        period_name: period.period_name || '',
        academic_year: period.academic_year || academicYear(currentManilaYear()),
        semester: period.semester || '1st Semester',
        start_date: period.start_date || '',
        end_date: period.end_date || '',
        required_hours: 80,
        working_days: period.working_days || 'Mon,Tue,Wed,Thu,Fri',
        is_active: period.is_active ?? true,
      });
    } else {
      setPeriodEditing(null);
      setPeriodForm({
        period_name: '',
        academic_year: form.academic_year || academicYear(currentManilaYear()),
        semester: form.semester || '1st Semester',
        start_date: form.immersion_start_date || '',
        end_date: form.immersion_end_date || '',
        required_hours: 80,
        working_days: form.working_days || 'Mon,Tue,Wed,Thu,Fri',
        is_active: true,
      });
    }
    setPeriodModal(true);
  };

  const handlePeriodSubmit = async (e) => {
    e.preventDefault();
    if (periodSaving) return;
    if (periodForm.end_date < periodForm.start_date) {
      showToast('The end date must be on or after the start date.', 'error');
      return;
    }
    setPeriodSaving(true);
    try {
      if (periodEditing) {
        await updateImmersionPeriod(periodEditing, periodForm);
        showToast('Immersion period updated.', 'success');
      } else {
        await createImmersionPeriod(periodForm);
        showToast('Immersion period created.', 'success');
      }
      setPeriodModal(false);
      await loadPeriods();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setPeriodSaving(false);
    }
  };

  const handleDeletePeriod = async () => {
    try {
      await deleteImmersionPeriod(deletePeriodModal.id);
      showToast('Immersion period deleted.', 'success');
      setDeletePeriodModal({ open: false, id: null, name: '' });
      loadPeriods();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const openArchiveModal = async (period) => {
    setArchiveModal({ open: true, period, preview: null, loading: true, error: '' });
    try {
      const data = await previewPeriodArchive(period.id);
      setArchiveModal((m) => m.period === period ? { ...m, preview: data.preview, loading: false } : m);
    } catch (err) {
      setArchiveModal((m) => m.period === period ? { ...m, loading: false, error: err.message } : m);
    }
  };

  const closeArchiveModal = () => {
    if (archiving) return;
    setArchiveModal({ open: false, period: null, preview: null, loading: false, error: '' });
  };

  const handleArchivePeriod = async () => {
    if (archiving || !archiveModal.period || !archiveModal.preview || archiveModal.preview.blocker) return;
    setArchiving(true);
    try {
      await archiveImmersionPeriod(archiveModal.period.id);
      showToast('Period archived. View it in Archived Periods.', 'success');
      setArchiving(false);
      closeArchiveModal();
      loadPeriods();
    } catch (err) {
      showToast(err.message, 'error');
      setArchiving(false);
    }
  };

  // Tones map onto the shared status-badge palette in the CSS module.
  const statusConfig = {
    upcoming: { label: 'Upcoming', tone: 'upcoming' },
    ongoing: { label: 'Ongoing', tone: 'ongoing' },
    completed: { label: 'Completed', tone: 'completed' },
    inactive: { label: 'Inactive', tone: 'inactive' },
  };

  const openMaintenanceModal = () => {
    setMaintenanceForm({
      message: maintenance.message || '',
      // datetime-local needs "YYYY-MM-DDTHH:mm", not an ISO string with a Z.
      estimatedEnd: toManilaInput(maintenance.estimatedEnd),
    });
    setMaintenanceModal(true);
  };

  const toggleMaintenance = async () => {
    const enabling = !maintenance.enabled;
    setMaintenanceSaving(true);
    try {
      const next = await setMaintenanceMode({
        enabled: enabling,
        message: maintenanceForm.message.trim() || null,
        estimatedEnd: maintenanceForm.estimatedEnd ? new Date(maintenanceForm.estimatedEnd + '+08:00').toISOString() : null,
      });
      // Push into the app-wide context so other tabs/views react immediately.
      reportMaintenance(next);
      showToast(enabling ? 'Maintenance mode enabled.' : 'Maintenance mode disabled.', 'success');
      setMaintenanceModal(false);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setMaintenanceSaving(false);
    }
  };

  const year = currentManilaYear();
  const academicYears = [...new Set([
    academicYear(year - 2), academicYear(year - 1), academicYear(year), academicYear(year + 1), academicYear(year + 2),
    ...periods.map((period) => period.academic_year), periodForm.academic_year,
  ])].filter(Boolean).sort();

  if (loading) {
    return (
      <div className={styles.page}>
        <div className={styles.loading}>
          <span className={styles.spinner} aria-hidden="true" />
          Loading settings…
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div className={styles.headerIdentity}>
          <div>
            <h1 className={styles.title}>System Settings</h1>
            <p className={styles.subtitle}>
              Manage the work immersion periods that drive each batch schedule. Changes here apply
              across every role in the Work Immersion System.
            </p>
          </div>
        </div>
      </div>

      <div className={styles.section}>
        <div className={styles.sectionHeader}>
          <div>
            <h2 className={styles.sectionTitle}>Immersion Periods</h2>
            <p className={styles.sectionSubtitle}>
              Create and manage the immersion periods that define each batch schedule.
            </p>
          </div>
          <button type="button" className={styles.addBtn} onClick={() => openPeriodModal()}>
            <Plus size={15} strokeWidth={2.2} aria-hidden="true" />
            Add Immersion Period
          </button>
        </div>

        <div className={styles.periodsTable}>
          <div className={styles.periodsHeader}>
            <span>Period</span>
            <span>Start Date</span>
            <span>End Date</span>
            <span>Status</span>
            <span>Batches</span>
            <span>Actions</span>
          </div>
          {periods.length > 0 ? (
            periods.map((period) => {
              const pStatus = period.status;
              const hasLinkedRecords = period.batch_count > 0 || period.account_count > 0 || period.deployment_count > 0;
              const pStatusInfo = statusConfig[pStatus];
              return (
                <div key={period.id} className={styles.periodRow}>
                  <div className={styles.periodName}>
                    <strong>{period.period_name}</strong>
                    <span className={styles.periodMeta}>{period.academic_year} - {period.semester}</span>
                    <span className={styles.periodMeta}>{period.deployment_blocker || 'Available for deployment scheduling'}</span>
                  </div>
                  <span>{formatDate(period.start_date)}</span>
                  <span>{formatDate(period.end_date)}</span>
                  <span>
                    <span className={`${styles.periodStatusBadge} ${styles[pStatusInfo.tone]}`}>
                      {pStatusInfo.label}
                    </span>
                  </span>
                  <span>{period.batch_count || 0}</span>
                  <div className={styles.periodActions}>
                    <button
                      type="button"
                      className={styles.periodEditBtn}
                      onClick={() => openPeriodModal(period)}
                    >
                      <Pencil size={12} strokeWidth={2} aria-hidden="true" />
                      Edit
                    </button>
                    <button
                      type="button"
                      className={styles.periodArchiveBtn}
                      onClick={() => openArchiveModal(period)}
                      title="Snapshot this period and remove its live data. Snapshot is viewable in Archived Periods."
                    >
                      <Archive size={12} strokeWidth={2} aria-hidden="true" />
                      Archive
                    </button>
                    <button
                      type="button"
                      className={styles.periodDeleteBtn}
                      disabled={hasLinkedRecords}
                      title={hasLinkedRecords ? 'Linked records must be archived after the period ends.' : undefined}
                      onClick={() => setDeletePeriodModal({ open: true, id: period.id, name: period.period_name })}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })
          ) : (
            <div className={styles.emptyPeriods}>
              <p>No immersion periods created yet.</p>
              <button type="button" className={styles.addBtn} onClick={() => openPeriodModal()}>
                <Plus size={15} strokeWidth={2.2} aria-hidden="true" />
                Add First Period
              </button>
            </div>
          )}
        </div>
      </div>

      <section
        className={`${styles.maintCard} ${maintenance.enabled ? styles.maintCardOn : ''}`}
        aria-labelledby="maintenance-section-title"
      >
        <div className={styles.maintHeader}>
          <div className={styles.maintIdentity}>
            <span className={styles.maintIcon} aria-hidden="true">
              <Wrench size={19} strokeWidth={1.9} />
            </span>
            <div>
              <h2 id="maintenance-section-title" className={styles.maintTitle}>
                Maintenance Mode
              </h2>
              <p className={styles.maintSubtitle}>
                Temporarily block students, teachers, supervisors and coordinators while you carry
                out system work. Admins stay signed in so you can always switch it back off.
              </p>
            </div>
          </div>

          <span className={`${styles.maintBadge} ${maintenance.enabled ? styles.maintBadgeOn : styles.maintBadgeOff}`}>
            {maintenance.enabled ? <TriangleAlert size={13} strokeWidth={2} /> : <CircleCheck size={13} strokeWidth={2} />}
            {maintenance.enabled ? 'On' : 'Off'}
          </span>
        </div>

        {maintenance.enabled ? (
          <div className={styles.maintNotice}>
            <strong>Maintenance mode is active.</strong>
            {maintenance.message}
            {toManilaInput(maintenance.estimatedEnd) && (
              <div>Expected back by {maintenanceFormatter.format(new Date(maintenance.estimatedEnd))} Philippine time.</div>
            )}
          </div>
        ) : (
          <p className={styles.maintIdle}>The system is available to all users.</p>
        )}

        <div className={styles.maintActions}>
          <button
            type="button"
            className={maintenance.enabled ? styles.maintStopBtn : styles.maintStartBtn}
            onClick={openMaintenanceModal}
          >
            {maintenance.enabled ? (
              <>
                <CircleCheck size={15} strokeWidth={2} aria-hidden="true" />
                Turn off maintenance
              </>
            ) : (
              <>
                <Wrench size={15} strokeWidth={2} aria-hidden="true" />
                Enable maintenance mode
              </>
            )}
          </button>
        </div>
      </section>

      {/* ADDITIONAL SETTINGS */}
      <section className={styles.additionalCard}>
        <div className={styles.additionalHeader}>
          <div className={styles.additionalIcon}>
            <SettingsIcon size={19} strokeWidth={1.9} />
          </div>
          <div>
            <h2 className={styles.additionalTitle}>Additional Settings</h2>
            <p className={styles.additionalSubtitle}>
              Customize your experience.
            </p>
          </div>
        </div>

        <div className={styles.additionalContent}>
          <div className={styles.themeField}>
            <label className={styles.themeLabel}>Theme</label>
            <button
              type="button"
              className={styles.themeButton}
              onClick={toggleTheme}
              aria-pressed={theme === 'dark'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                padding: '10px 16px',
                border: '1px solid #e6dfe2',
                borderRadius: '9px',
                background: '#fffdfd',
                color: '#26313f',
                fontFamily: 'inherit',
                fontSize: '0.82rem',
                fontWeight: 700,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
                minWidth: '150px',
              }}
            >
              <span>{theme === 'dark' ? 'Dark' : 'Light'}</span>
              <span
                style={{
                  width: '38px',
                  height: '20px',
                  borderRadius: '999px',
                  background: theme === 'dark' ? '#8b1e2d' : '#dcc9cf',
                  position: 'relative',
                  transition: 'background 0.15s ease',
                  flexShrink: 0,
                }}
              >
                <span
                  style={{
                    position: 'absolute',
                    top: '2px',
                    left: theme === 'dark' ? '20px' : '2px',
                    width: '16px',
                    height: '16px',
                    borderRadius: '50%',
                    background: '#ffffff',
                    transition: 'left 0.15s ease',
                  }}
                />
              </span>
            </button>
          </div>
        </div>
      </section>

      {maintenanceModal && (
        <div
          className={styles.modalOverlay}
          role="dialog"
          aria-modal="true"
          aria-labelledby="maintenance-modal-title"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setMaintenanceModal(false); }}
        >
          <div className={styles.modal}>
            <div className={styles.modalHeader}>
              <h3 id="maintenance-modal-title">
                {maintenance.enabled ? 'Turn off maintenance mode' : 'Enable maintenance mode'}
              </h3>
              <button
                type="button"
                className={styles.modalClose}
                onClick={() => setMaintenanceModal(false)}
                aria-label="Close"
              >
                <X size={16} strokeWidth={2} />
              </button>
            </div>
            <div className={styles.modalForm}>
              {maintenance.enabled ? (
                <p className={styles.maintIntro}>
                  Everyone except admins will be able to use the system again as soon as you
                  confirm.
                </p>
              ) : (
                <>
                  <p className={styles.maintIntro}>
                    All student, teacher, supervisor and coordinator accounts will be signed out and
                    blocked from signing in until you turn this off. Admin accounts are not affected.
                  </p>

                  <div className={styles.fieldFull}>
                    <label htmlFor="maintenance_message">Reason shown to users</label>
                    <textarea
                      id="maintenance_message"
                      rows={3}
                      value={maintenanceForm.message}
                      onChange={(e) => setMaintenanceForm((f) => ({ ...f, message: e.target.value }))}
                      placeholder="e.g. Scheduled database upgrade. Please check back shortly."
                    />
                  </div>

                  <div className={styles.fieldFull}>
                    <label htmlFor="maintenance_estimated_end">Expected back by, Philippine time (optional)</label>
                    <input
                      id="maintenance_estimated_end"
                      type="datetime-local"
                      value={maintenanceForm.estimatedEnd}
                      onChange={(e) => setMaintenanceForm((f) => ({ ...f, estimatedEnd: e.target.value }))}
                    />
                  </div>
                </>
              )}

              <div className={styles.modalActions}>
                <button
                  type="button"
                  className={styles.cancelBtn}
                  onClick={() => setMaintenanceModal(false)}
                  disabled={maintenanceSaving}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={maintenance.enabled ? styles.maintStopBtn : styles.archiveConfirmBtn}
                  onClick={toggleMaintenance}
                  disabled={maintenanceSaving}
                >
                  {maintenanceSaving
                    ? 'Saving…'
                    : maintenance.enabled
                      ? 'Turn off maintenance'
                      : 'Enable maintenance mode'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {periodModal && (
        <div className={styles.modalOverlay}>
          <div className={styles.modal}>
            <div className={styles.modalHeader}>
              <h3>{periodEditing ? 'Edit Immersion Period' : 'Add Immersion Period'}</h3>
              <button type="button" className={styles.modalClose} onClick={() => setPeriodModal(false)} disabled={periodSaving} aria-label="Close">
                <X size={16} strokeWidth={2} />
              </button>
            </div>
            <form onSubmit={handlePeriodSubmit} className={styles.modalForm}>
              <div className={styles.grid}>
                <div className={styles.fieldFull}>
                  <label htmlFor="period_name">Period Name</label>
                  <input
                    id="period_name"
                    name="period_name"
                    value={periodForm.period_name}
                    onChange={handlePeriodChange}
                    placeholder="e.g. Batch 2027-A"
                    required
                  />
                </div>
                <div className={styles.field}>
                  <label htmlFor="period_academic_year">Academic Year</label>
                  <select id="period_academic_year" name="academic_year" value={periodForm.academic_year} onChange={handlePeriodChange}>
                    {academicYears.map((y) => <option key={y} value={y}>{y}</option>)}
                  </select>
                </div>
                <div className={styles.field}>
                  <label htmlFor="period_semester">Semester</label>
                  <select id="period_semester" name="semester" value={periodForm.semester} onChange={handlePeriodChange}>
                    {SEMESTER_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div className={styles.field}>
                  <label htmlFor="period_start_date">Start Date</label>
                  <input
                    id="period_start_date"
                    name="start_date"
                    type="date"
                    value={periodForm.start_date}
                    onChange={handlePeriodChange}
                    required
                  />
                </div>
                <div className={styles.field}>
                  <label htmlFor="period_end_date">End Date</label>
                  <input
                    id="period_end_date"
                    name="end_date"
                    type="date"
                    min={periodForm.start_date || undefined}
                    value={periodForm.end_date}
                    onChange={handlePeriodChange}
                    required
                  />
                </div>
                <div className={styles.field}>
                  <label htmlFor="period_required_hours">Required Hours</label>
                  <input
                    id="period_required_hours"
                    name="required_hours"
                    type="number"
                    value={periodForm.required_hours}
                    readOnly
                  />
                </div>
                <div className={styles.field}>
                  <label htmlFor="period_working_days">Working Days</label>
                  <input
                    id="period_working_days"
                    name="working_days"
                    value={periodForm.working_days}
                    onChange={handlePeriodChange}
                    placeholder="Mon,Tue,Wed,Thu,Fri"
                  />
                </div>
              </div>
              <label className={styles.toggleItem}>
                <input
                  type="checkbox"
                  name="is_active"
                  checked={periodForm.is_active}
                  onChange={handlePeriodChange}
                />
                <span className={styles.toggleLabel}>Active for scheduling</span>
              </label>
              <div className={styles.modalActions}>
                <button type="button" className={styles.cancelBtn} onClick={() => setPeriodModal(false)} disabled={periodSaving}>Cancel</button>
                <button type="submit" className={styles.saveBtn} disabled={periodSaving}>{periodSaving ? 'Saving...' : periodEditing ? 'Update' : 'Create'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={deletePeriodModal.open}
        title="Delete Immersion Period"
        message={`Are you sure you want to delete "${deletePeriodModal.name}"? This action cannot be undone.`}
        confirmLabel="Delete"
        isDestructive
        onConfirm={handleDeletePeriod}
        onClose={() => setDeletePeriodModal({ open: false, id: null, name: '' })}
      />

      {archiveModal.open && (
        <div className={styles.modalOverlay}>
          <div className={styles.modal}>
            <div className={styles.modalHeader}>
              <h3>Archive Immersion Period</h3>
              <button type="button" className={styles.modalClose} onClick={closeArchiveModal} disabled={archiving} aria-label="Close">
                <X size={16} strokeWidth={2} />
              </button>
            </div>
            <div className={styles.modalForm}>
              <p className={styles.archiveIntro}>
                <strong>{archiveModal.period?.period_name}</strong> and its linked records will be snapshotted.
                The live period batches and deployments will be removed.
              </p>
              {archiveModal.loading ? (
                <p className={styles.muted}>Loading snapshot preview…</p>
              ) : archiveModal.error ? (
                <p className={styles.error}>{archiveModal.error}</p>
              ) : archiveModal.preview?.alreadyArchived ? (
                <p className={styles.error}>This period has already been archived.</p>
              ) : archiveModal.preview ? (
                <>
                  {archiveModal.preview.blocker && <p className={styles.error}>{archiveModal.preview.blocker}</p>}
                  <div className={styles.archiveSummary}>
                    <div className={styles.archiveStat}><span>Students</span><strong>{archiveModal.preview.counts.students}</strong></div>
                    <div className={styles.archiveStat}><span>Teachers</span><strong>{archiveModal.preview.counts.teachers}</strong></div>
                    <div className={styles.archiveStat}><span>Supervisors</span><strong>{archiveModal.preview.counts.supervisors}</strong></div>
                    <div className={styles.archiveStat}><span>Coordinators</span><strong>{archiveModal.preview.counts.coordinators}</strong></div>
                    <div className={styles.archiveStat}><span>Batches</span><strong>{archiveModal.preview.counts.batches}</strong></div>
                    <div className={styles.archiveStat}><span>Accounts retained</span><strong>{archiveModal.preview.retainedAccounts}</strong></div>
                    <div className={styles.archiveStat}><span>Accounts removed</span><strong>{archiveModal.preview.removedAccounts}</strong></div>
                  </div>
                </>
              ) : null}
              <p className={styles.archiveWarning}>
                Archiving cannot be undone. Staff and students with records outside this period keep their accounts.
              </p>
              <div className={styles.modalActions}>
                <button
                  type="button"
                  className={styles.cancelBtn}
                  onClick={closeArchiveModal}
                  disabled={archiving}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className={styles.archiveConfirmBtn}
                  onClick={handleArchivePeriod}
                  disabled={archiving || archiveModal.loading || !archiveModal.preview || !!archiveModal.preview.blocker}
                >
                  {archiving ? 'Archiving…' : 'Archive period'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
