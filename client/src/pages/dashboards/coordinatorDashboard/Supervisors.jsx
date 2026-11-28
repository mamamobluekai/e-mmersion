import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  MoreHorizontal,
  Plus,
  Save,
  Star,
  X,
  Settings,
} from 'lucide-react';
import {
  assignPartnerSupervisor,
  createPartnerInstitution,
  deactivatePartnerInstitution,
  deactivatePartnerSupervisor,
  getPartnerInstitutions,
  reactivatePartnerInstitution,
  resendPartnerSupervisorActivation,
  restorePartnerSupervisor,
  updatePartnerInstitution,
  updatePartnerSupervisor,
} from '../../../api/coordinatorApi';
import { getAdminSettings, updateAdminSettings } from '../../../api/adminApi';
import { getInstitutionFeedbackRatings } from '../../../api/evaluationApi';
import { matchMarinduqueAddress } from '../../../utils/marinduqueAddress';
import styles from './Supervisors.module.css';

const INDUSTRIES = [
  'IT',
  'Healthcare',
  'Engineering',
  'Education',
  'Manufacturing',
  'Hospitality',
  'Government',
  'Business and Finance',
  'Agriculture',
  'Other',
];

const EMPTY_INSTITUTION = {
  name: '',
  industry: '',
  description: '',
  address: '',
  supervisor: { fullName: '', email: '', phone: '' },
};

const EMPTY_SUPERVISOR = { fullName: '', email: '', phone: '' };
const SUPERVISOR_DIALOG = {
  edit: { title: 'Edit Supervisor', submit: 'Save Supervisor' },
  assign: { title: 'Assign Supervisor', submit: 'Assign Supervisor' },
  replace: { title: 'Replace Supervisor', submit: 'Replace Supervisor' },
  restore: { title: 'Restore Former Supervisor', submit: 'Restore Supervisor' },
};

function supervisorName(supervisor) {
  return [supervisor?.first_name, supervisor?.last_name].filter(Boolean).join(' ') || 'No supervisor assigned';
}

function formatDate(value) {
  if (!value) return '—';
  return new Date(value).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function statusLabel(status) {
  if (status === 'pending_activation') return 'Awaiting activation';
  if (['approved', 'active'].includes(String(status || '').toLowerCase())) return 'Active account';
  if (status === 'disapproved') return 'Deactivated';
  return status || 'Unknown status';
}

function revealInstitution(card) {
  card?.scrollIntoView({ block: 'nearest' });
}

function InstitutionDialog({ titleId, opener, onClose, children }) {
  const dialogRef = useRef(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    dialog.querySelector('[data-initial-focus]')?.focus();
    return () => {
      dialog.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);

  return (
    <dialog
      ref={dialogRef}
      className={styles.modal}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {children}
    </dialog>
  );
}

function CompanyAddressField({ value, onChange, focusAddress }) {
  const textareaRef = useRef(null);
  const { hasProvince, suggestions } = matchMarinduqueAddress(value);
  const matches = suggestions.filter(({ address }) => address.length <= 2000);
  const complete = matches.some(({ address }) => address === value.trim());

  return (
    <div className={`${styles.field} ${styles.fieldWide}`}>
      <label htmlFor="company-address">Company Address *</label>
      <textarea
        ref={textareaRef}
        id="company-address"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={2000}
        rows={2}
        required
        aria-describedby="company-address-help"
        data-initial-focus={focusAddress ? '' : undefined}
      />
      <small id="company-address-help" className={styles.addressHelp} aria-live="polite">
        {complete ? 'Marinduque locality matched.' : matches.length
          ? 'Use a suggested Marinduque locality to complete the address.'
          : hasProvince ? 'Marinduque entered. Add the barangay and municipality for a more specific match.'
          : 'Include the barangay and municipality, such as Tabi, Boac. Add any sitio, purok, or street before them.'}
      </small>
      {!complete && matches.length > 0 && (
        <div className={styles.addressSuggestions} role="group" aria-label="Suggested Marinduque localities">
          {matches.map(({ name, address }) => (
            <button
              key={name}
              type="button"
              className={styles.secondaryButton}
              onClick={() => {
                textareaRef.current.focus();
                onChange(address);
              }}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Supervisors() {
  const [params, setParams] = useSearchParams();
  const linkedInstitutionId = params.get('institution');
  const [institutions, setInstitutions] = useState([]);
  const [ratings, setRatings] = useState(null);
  const [ratingSort, setRatingSort] = useState('name');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [pageError, setPageError] = useState('');
  const [notice, setNotice] = useState(null);
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [expandedHistory, setExpandedHistory] = useState({});
  const [openActionMenu, setOpenActionMenu] = useState(null);
  const [institutionModal, setInstitutionModal] = useState(null);
  const [institutionForm, setInstitutionForm] = useState(EMPTY_INSTITUTION);
  const [supervisorModal, setSupervisorModal] = useState(null);
  const [supervisorForm, setSupervisorForm] = useState(EMPTY_SUPERVISOR);
  const [formError, setFormError] = useState('');
  const actionMenuRef = useRef(null);
  const actionMenuButtonRef = useRef(null);
  const addButtonRef = useRef(null);
  const [restoreUserId, setRestoreUserId] = useState('');
  const [hoursModal, setHoursModal] = useState(null);
  const [hoursForm, setHoursForm] = useState({ required_hours: 80 });
  const hoursButtonRef = useRef(null);

  const loadInstitutions = useCallback(async () => {
    setLoading(true);
    setPageError('');
    try {
      const [data, feedback] = await Promise.all([
        getPartnerInstitutions(),
        getInstitutionFeedbackRatings().catch(() => null),
      ]);
      setInstitutions(data.institutions || []);
      setRatings(feedback ? new Map(feedback.ratings.map((item) => [item.institution_id, item])) : null);
    } catch (err) {
      setPageError(err.message || 'Could not load partner institutions.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadInstitutions();
  }, [loadInstitutions]);

  useEffect(() => {
    if (openActionMenu === null) return undefined;

    const handlePointerDown = (event) => {
      if (!actionMenuRef.current?.contains(event.target)) setOpenActionMenu(null);
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setOpenActionMenu(null);
        actionMenuButtonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openActionMenu]);

  const filteredInstitutions = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = institutions.filter((institution) => {
      if (!showInactive && !institution.is_active && String(institution.id) !== linkedInstitutionId) return false;
      if (!query) return true;
      const supervisor = institution.current_supervisor;
      return [
        institution.name,
        institution.industry,
        institution.address,
        supervisor?.first_name,
        supervisor?.last_name,
        supervisor?.email,
      ].some((value) => String(value || '').toLowerCase().includes(query));
    });
    if (!ratings || ratingSort === 'name') return filtered;
    return filtered.sort((a, b) => {
      const aRating = ratings.get(a.id);
      const bRating = ratings.get(b.id);
      if (!aRating || !bRating) return Number(Boolean(bRating)) - Number(Boolean(aRating));
      return (ratingSort === 'highest' ? bRating.average - aRating.average : aRating.average - bRating.average)
        || bRating.responses - aRating.responses || a.name.localeCompare(b.name);
    });
  }, [institutions, search, showInactive, linkedInstitutionId, ratings, ratingSort]);

  const openNewInstitution = () => {
    setInstitutionForm({ ...EMPTY_INSTITUTION, supervisor: { ...EMPTY_SUPERVISOR } });
    setInstitutionModal({ mode: 'create', opener: addButtonRef.current });
    setFormError('');
  };

  const openEditInstitution = useCallback((institution, focusAddress = false) => {
    setInstitutionForm({
      name: institution.name || '',
      industry: institution.industry || 'Other',
      description: institution.description || '',
      address: institution.address || '',
      supervisor: { ...EMPTY_SUPERVISOR },
    });
    const opener = document.getElementById(`institution-actions-${institution.id}`) || addButtonRef.current;
    setInstitutionModal({ mode: 'edit', institution, focusAddress, opener });
    setFormError('');
  }, []);

  useEffect(() => {
    if (params.get('edit') !== 'address' || !linkedInstitutionId || loading) return;
    const institution = institutions.find(({ id }) => String(id) === linkedInstitutionId);
    if (!institution) return;
    openEditInstitution(institution, true);
    const next = new URLSearchParams(params);
    next.delete('edit');
    setParams(next, { replace: true, preventScrollReset: true });
  }, [institutions, linkedInstitutionId, loading, openEditInstitution, params, setParams]);

  const closeInstitutionModal = () => {
    if (!saving) {
      setInstitutionModal(null);
      setFormError('');
    }
  };

  const openSupervisorModal = (institution, mode) => {
    const current = institution.current_supervisor;
    setSupervisorForm(
      mode === 'edit' && current
        ? {
            fullName: supervisorName(current),
            email: current.email || '',
            phone: current.phone || '',
          }
        : { ...EMPTY_SUPERVISOR },
    );
    const candidates = new Map();
    if (mode === 'restore') {
      for (const entry of institution.supervisor_history) {
        if (entry.can_restore && !candidates.has(entry.user_id)) candidates.set(entry.user_id, entry);
      }
    }
    const formerSupervisors = [...candidates.values()];
    setRestoreUserId(formerSupervisors.length === 1 ? String(formerSupervisors[0].user_id) : '');
    setSupervisorModal({ institution, mode, formerSupervisors, opener: actionMenuButtonRef.current });
    setFormError('');
  };

  const closeSupervisorModal = () => {
    if (!saving) {
      setSupervisorModal(null);
      setFormError('');
    }
  };

  const openHoursModal = async () => {
    try {
      const settings = await getAdminSettings();
      setHoursForm({ required_hours: settings?.required_hours || 80 });
    } catch (err) {
      setHoursForm({ required_hours: 80 });
    }
    setHoursModal({ opener: hoursButtonRef.current });
    setFormError('');
  };

  const closeHoursModal = () => {
    if (!saving) {
      setHoursModal(null);
      setFormError('');
    }
  };

  const handleHoursSubmit = async (event) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setFormError('');
    try {
      await updateAdminSettings({ required_hours: hoursForm.required_hours });
      setHoursModal(null);
      setNotice({ type: 'success', message: `Work immersion hours updated to ${hoursForm.required_hours}.` });
    } catch (err) {
      setFormError(err.message || 'Could not update work immersion hours.');
    } finally {
      setSaving(false);
    }
  };

  const handleInstitutionSubmit = async (event) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setFormError('');
    try {
      let response;
      if (institutionModal.mode === 'create') {
        response = await createPartnerInstitution(institutionForm);
      } else {
        const { name, industry, description, address } = institutionForm;
        response = await updatePartnerInstitution(institutionModal.institution.id, {
          name,
          industry,
          description,
          address,
        });
      }
      setInstitutionModal(null);
      setNotice({
        type: response.emailNotification?.sent === false ? 'warning' : 'success',
        message: response.emailNotification?.message ||
          (institutionModal.mode === 'create'
            ? 'Partner institution and supervisor account created.'
            : 'Partner institution updated.'),
      });
      await loadInstitutions();
    } catch (err) {
      setFormError(err.message || 'Could not save this partner institution.');
    } finally {
      setSaving(false);
    }
  };

  const handleSupervisorSubmit = async (event) => {
    event.preventDefault();
    if (saving || !supervisorModal) return;
    setSaving(true);
    setFormError('');
    try {
      const { institution, mode } = supervisorModal;
      let response;
      if (mode === 'edit') {
        response = await updatePartnerSupervisor(
          institution.id,
          institution.current_supervisor.id,
          supervisorForm,
        );
      } else if (mode === 'restore') {
        response = await restorePartnerSupervisor(institution.id, restoreUserId);
      } else {
        response = await assignPartnerSupervisor(institution.id, supervisorForm);
      }
      setSupervisorModal(null);
      const message = mode === 'restore'
        ? ['Supervisor assignment restored.', response.emailNotification?.message].filter(Boolean).join(' ')
        : response.emailNotification?.message || (mode === 'edit' ? 'Supervisor information updated.' : 'Supervisor assigned.');
      setNotice({
        type: response.emailNotification?.sent === false ? 'warning' : 'success',
        message: response.supervisorAccessRetained
          ? `${message} The former supervisor keeps access through a separate deployment affiliation.`
          : message,
      });
      await loadInstitutions();
    } catch (err) {
      setFormError(err.message || 'Could not save supervisor information.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeactivateInstitution = async (institution) => {
    const supervisorMessage = institution.current_supervisor
      ? ' The supervisor assignment will end. The account stays available if the supervisor has a deployment affiliation at another active institution.'
      : '';
    if (!window.confirm(`Deactivate ${institution.name}?${supervisorMessage} Assignment history will be retained.`)) return;
    setActionBusy(true);
    setPageError('');
    try {
      const response = await deactivatePartnerInstitution(institution.id);
      setNotice({
        type: 'success',
        message: response.supervisorAccessRetained
          ? `${institution.name} deactivated. The supervisor keeps access through another active institution.`
          : `${institution.name} deactivated.`,
      });
      await loadInstitutions();
    } catch (err) {
      setPageError(err.message || 'Could not deactivate this institution.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleReactivateInstitution = async (institution) => {
    setActionBusy(true);
    setPageError('');
    try {
      await reactivatePartnerInstitution(institution.id);
      setNotice({ type: 'success', message: `${institution.name} reactivated. Assign a new supervisor or restore an eligible former supervisor.` });
      await loadInstitutions();
    } catch (err) {
      setPageError(err.message || 'Could not reactivate this institution.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeactivateSupervisor = async (institution) => {
    const supervisor = institution.current_supervisor;
    if (!window.confirm(`End the assignment for ${supervisorName(supervisor)}? The assignment will stay in history. The account stays available if the supervisor has a separate active deployment affiliation.`)) return;
    setActionBusy(true);
    setPageError('');
    try {
      const response = await deactivatePartnerSupervisor(institution.id, supervisor.id);
      setNotice({ type: 'success', message: response.message });
      await loadInstitutions();
    } catch (err) {
      setPageError(err.message || 'Could not deactivate this supervisor.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleResendActivation = async (institution) => {
    const supervisor = institution.current_supervisor;
    setActionBusy(true);
    setPageError('');
    try {
      const response = await resendPartnerSupervisorActivation(institution.id, supervisor.id);
      setNotice({
        type: response.emailNotification?.sent ? 'success' : 'warning',
        message: response.emailNotification?.message || 'Activation credentials resent.',
      });
    } catch (err) {
      setPageError(err.message || 'Could not resend supervisor activation credentials.');
    } finally {
      setActionBusy(false);
    }
  };

  const runMenuAction = (action) => {
    setOpenActionMenu(null);
    action();
  };

  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <div>
          <p className={styles.eyebrow}>Work Immersion placements</p>
          <h1>Partner Institutions</h1>
          <p>
            Register host organizations, manage workplace supervisors, and retain
            a history of supervisor assignments.
          </p>
        </div>
        <div className={styles.headerActions}>
          <button type="button" className={styles.secondaryButton} ref={hoursButtonRef} onClick={openHoursModal}>
            <Settings size={17} aria-hidden="true" />
            Work Immersion Hours
          </button>
          <button type="button" className={styles.primaryButton} ref={addButtonRef} onClick={openNewInstitution}>
            <Plus size={17} aria-hidden="true" />
            Add Institution
          </button>
        </div>
      </header>

      {pageError && (
        <div className={styles.alertError} role="alert">
          <AlertCircle size={17} aria-hidden="true" />
          {pageError}
        </div>
      )}
      {notice && (
        <div className={notice.type === 'success' ? styles.alertSuccess : styles.alertWarning} role="status">
          {notice.type === 'success'
            ? <CheckCircle2 size={17} aria-hidden="true" />
            : <AlertCircle size={17} aria-hidden="true" />}
          <span>{notice.message}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message">
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}

      <section className={styles.toolbar} aria-label="Institution filters">
        <label className={styles.searchField}>
          <span className={styles.srOnly}>Search institutions</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search company, industry, supervisor..."
          />
        </label>
        <label className={styles.ratingSort}>
          <span className={styles.srOnly}>Sort institutions</span>
          <select value={ratingSort} onChange={(event) => setRatingSort(event.target.value)} disabled={!ratings}>
            <option value="name">Default order</option>
            <option value="highest">Highest rating first</option>
            <option value="lowest">Lowest rating first</option>
          </select>
        </label>
        <label className={styles.inactiveToggle}>
          <input
            type="checkbox"
            checked={showInactive}
            onChange={(event) => setShowInactive(event.target.checked)}
          />
          Show inactive
        </label>
      </section>

      {loading && institutions.length === 0 ? (
        <div className={styles.stateMessage}>Loading partner institutions...</div>
      ) : filteredInstitutions.length === 0 ? (
        <div className={styles.emptyState}>
          <span className={styles.emptyIcon}><Building2 size={22} aria-hidden="true" /></span>
          <h2>{search ? 'No matching institutions' : 'No partner institutions yet'}</h2>
          <p>
            {search
              ? 'Try another company, industry, or supervisor search.'
              : 'Add an institution and register its workplace supervisor to get started.'}
          </p>
          {!search && (
            <button type="button" className={styles.secondaryButton} onClick={openNewInstitution}>
              <Plus size={16} aria-hidden="true" /> Add Institution
            </button>
          )}
        </div>
      ) : (
        <section className={styles.institutionGrid} aria-label="Partner institution list">
          {filteredInstitutions.map((institution) => {
            const supervisor = institution.current_supervisor;
            const rating = ratings?.get(institution.id);
            const historyExpanded = Boolean(expandedHistory[institution.id]);
            const previousAssignmentCount = (institution.supervisor_history || [])
              .filter((entry) => Boolean(entry.ended_at)).length;
            const menuOpen = openActionMenu === institution.id;
            const linked = String(institution.id) === linkedInstitutionId;
            return (
              <article className={styles.institutionCard} key={institution.id}
                ref={linked ? revealInstitution : undefined} aria-current={linked ? 'location' : undefined}>
                <div className={styles.cardHeader}>
                  <div className={styles.companyHeading}>
                    <div className={styles.companyTitleRow}>
                      <h2>{institution.name}</h2>
                      <span className={`${styles.statusBadge} ${institution.is_active ? styles.statusActive : styles.statusInactive}`}>
                        {institution.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    <p className={styles.industry}>{institution.industry || 'Industry not specified'}</p>
                  </div>
                  <div
                    className={styles.actionMenuWrap}
                    ref={menuOpen ? actionMenuRef : null}
                  >
                    <button
                      type="button"
                      id={`institution-actions-${institution.id}`}
                      className={styles.menuButton}
                      aria-label={`Actions for ${institution.name}`}
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      disabled={actionBusy}
                      ref={menuOpen ? actionMenuButtonRef : null}
                      onClick={() => setOpenActionMenu(menuOpen ? null : institution.id)}
                    >
                      <MoreHorizontal size={19} aria-hidden="true" />
                    </button>
                    {menuOpen && (
                      <div className={styles.actionMenu} role="menu" aria-label={`${institution.name} actions`}>
                        {institution.is_active ? (
                          <>
                            <button type="button" role="menuitem" onClick={() => runMenuAction(() => openEditInstitution(institution))}>
                              Edit Institution
                            </button>
                            {supervisor ? (
                              <>
                                <button type="button" role="menuitem" onClick={() => runMenuAction(() => openSupervisorModal(institution, 'edit'))}>
                                  Edit Supervisor
                                </button>
                                <button type="button" role="menuitem" onClick={() => runMenuAction(() => openSupervisorModal(institution, 'replace'))}>
                                  Replace Supervisor
                                </button>
                                {supervisor.status === 'pending_activation' && (
                                  <button type="button" role="menuitem" disabled={actionBusy} onClick={() => runMenuAction(() => handleResendActivation(institution))}>
                                    Resend Activation
                                  </button>
                                )}
                                <button type="button" role="menuitem" className={styles.destructiveMenuItem} disabled={actionBusy} onClick={() => runMenuAction(() => handleDeactivateSupervisor(institution))}>
                                  Deactivate Supervisor
                                </button>
                              </>
                            ) : (
                              <>
                                <button type="button" role="menuitem" onClick={() => runMenuAction(() => openSupervisorModal(institution, 'assign'))}>
                                  Assign Supervisor
                                </button>
                                {institution.supervisor_history?.some((entry) => entry.can_restore) && (
                                  <button type="button" role="menuitem" onClick={() => runMenuAction(() => openSupervisorModal(institution, 'restore'))}>
                                    Restore Former Supervisor
                                  </button>
                                )}
                              </>
                            )}
                            <div className={styles.menuDivider} role="separator" />
                            <button type="button" role="menuitem" className={styles.destructiveMenuItem} disabled={actionBusy} onClick={() => runMenuAction(() => handleDeactivateInstitution(institution))}>
                              Deactivate Institution
                            </button>
                          </>
                        ) : (
                          <button type="button" role="menuitem" onClick={() => runMenuAction(() => handleReactivateInstitution(institution))}>
                            Reactivate Institution
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {institution.description && <p className={styles.description} title={institution.description}>{institution.description}</p>}
                <p className={styles.addressLine} title={institution.address || ''}>
                  {institution.address || 'Address not provided'}
                </p>

                <div className={styles.feedbackLine}>
                  <Star size={16} fill={rating ? 'currentColor' : 'none'} aria-hidden="true" />
                  {rating ? (
                    <>
                      <strong>{rating.average.toFixed(2)} / 5</strong>
                      <span>{rating.responses} {rating.responses === 1 ? 'student response' : 'student responses'}</span>
                      {rating.highest_rank === 1 && <span className={styles.topRating}>Highest rated</span>}
                      {rating.lowest_rank === 1 && rating.highest_rank > 1 && <span className={styles.lowRating}>Lowest rated</span>}
                    </>
                  ) : <span>{ratings ? 'No student ratings yet' : 'Student ratings unavailable'}</span>}
                </div>

                <div className={styles.supervisorInfo}>
                  <div className={styles.supervisorField}>
                    <span>Workplace Supervisor</span>
                    <strong>{supervisorName(supervisor)}</strong>
                  </div>
                  <div className={styles.supervisorField}>
                    <span>Email</span>
                    <strong title={supervisor?.email || ''}>{supervisor?.email || 'Not provided'}</strong>
                  </div>
                  <div className={styles.supervisorField}>
                    <span>Contact Number</span>
                    <strong>{supervisor?.phone || 'Not provided'}</strong>
                  </div>
                  <div className={styles.supervisorField}>
                    <span>Account Status</span>
                    <span className={`${styles.accountBadge} ${supervisor?.status === 'pending_activation' ? styles.accountPending : supervisor ? styles.accountActive : styles.accountInactive}`}>
                      {supervisor ? statusLabel(supervisor.status) : 'Unassigned'}
                    </span>
                  </div>
                </div>

                {institution.supervisor_history?.length > 0 && (
                  <div className={styles.historySection}>
                    <button
                      type="button"
                      className={styles.historyToggle}
                      aria-expanded={historyExpanded}
                      onClick={() => setExpandedHistory((state) => ({
                        ...state,
                        [institution.id]: !state[institution.id],
                      }))}
                    >
                      <span>
                        Supervisor assignment history
                        <small>{previousAssignmentCount} previous</small>
                      </span>
                      <span className={styles.historyToggleAction}>{historyExpanded ? 'Hide' : 'View'}</span>
                    </button>
                    {historyExpanded && (
                      <ol className={styles.historyList}>
                        {institution.supervisor_history.map((entry) => (
                          <li key={entry.assignment_id}>
                            <strong>{supervisorName(entry)}</strong>
                            <span>{entry.email}</span>
                            <small>
                              Assigned {formatDate(entry.assigned_at)}
                              {entry.ended_at ? ` · ${entry.end_reason || 'Ended'} ${formatDate(entry.ended_at)}` : ' · Current assignment'}
                            </small>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </section>
      )}

      {institutionModal && (
        <InstitutionDialog titleId="institution-form-title" opener={institutionModal.opener} onClose={closeInstitutionModal}>
            <header className={styles.modalHeader}>
              <div>
                <p className={styles.eyebrow}>{institutionModal.mode === 'create' ? 'New partner' : 'Institution profile'}</p>
                <h2 id="institution-form-title">{institutionModal.mode === 'create' ? 'Add Institution' : 'Edit Institution'}</h2>
              </div>
              <button type="button" className={styles.closeButton} onClick={closeInstitutionModal} disabled={saving} aria-label="Close">
                <X size={19} aria-hidden="true" />
              </button>
            </header>
            <form onSubmit={handleInstitutionSubmit}>
              <div className={styles.modalBody}>
                {formError && <p className={styles.formError} role="alert"><AlertCircle size={15} />{formError}</p>}
                <div className={styles.formGrid}>
                  <label className={styles.field}>
                    <span>Company / Institution Name *</span>
                    <input value={institutionForm.name} onChange={(event) => setInstitutionForm((form) => ({ ...form, name: event.target.value }))} maxLength={255} required />
                  </label>
                  <label className={styles.field}>
                    <span>Company Type / Industry *</span>
                    <select value={institutionForm.industry} onChange={(event) => setInstitutionForm((form) => ({ ...form, industry: event.target.value }))} required>
                      <option value="" disabled>Select an industry</option>
                      {INDUSTRIES.map((industry) => <option key={industry} value={industry}>{industry}</option>)}
                    </select>
                  </label>
                  <CompanyAddressField
                    value={institutionForm.address}
                    onChange={(address) => setInstitutionForm((form) => ({ ...form, address }))}
                    focusAddress={institutionModal.focusAddress}
                  />
                  <label className={`${styles.field} ${styles.fieldWide}`}>
                    <span>Short Description</span>
                    <textarea value={institutionForm.description} onChange={(event) => setInstitutionForm((form) => ({ ...form, description: event.target.value }))} maxLength={2500} rows={3} />
                  </label>
                </div>
                {institutionModal.mode === 'create' && (
                  <div className={styles.supervisorFormSection}>
                    <h3>Assigned Workplace Supervisor</h3>
                    <p>The supervisor receives a temporary password by email, accepts the Terms and Agreement, then sets a permanent password.</p>
                    <div className={styles.formGrid}>
                      <label className={styles.field}>
                        <span>Full Name *</span>
                        <input value={institutionForm.supervisor.fullName} onChange={(event) => setInstitutionForm((form) => ({ ...form, supervisor: { ...form.supervisor, fullName: event.target.value } }))} maxLength={200} autoComplete="name" required />
                      </label>
                      <label className={styles.field}>
                        <span>Email Address *</span>
                        <input type="email" value={institutionForm.supervisor.email} onChange={(event) => setInstitutionForm((form) => ({ ...form, supervisor: { ...form.supervisor, email: event.target.value } }))} maxLength={255} autoComplete="email" required />
                      </label>
                      <label className={styles.field}>
                        <span>Contact Number</span>
                        <input type="tel" value={institutionForm.supervisor.phone} onChange={(event) => setInstitutionForm((form) => ({ ...form, supervisor: { ...form.supervisor, phone: event.target.value } }))} maxLength={50} autoComplete="tel" />
                      </label>
                    </div>
                  </div>
                )}
              </div>
              <footer className={styles.modalFooter}>
                <button type="button" className={styles.secondaryButton} onClick={closeInstitutionModal} disabled={saving}>Cancel</button>
                <button type="submit" className={styles.primaryButton} disabled={saving}>
                  <Save size={16} aria-hidden="true" />
                  {saving ? 'Saving...' : institutionModal.mode === 'create' ? 'Create Institution' : 'Save Changes'}
                </button>
              </footer>
            </form>
        </InstitutionDialog>
      )}

      {supervisorModal && (
        <InstitutionDialog titleId="supervisor-form-title" opener={supervisorModal.opener} onClose={closeSupervisorModal}>
            <header className={styles.modalHeader}>
              <div>
                <p className={styles.eyebrow}>{supervisorModal.institution.name}</p>
                <h2 id="supervisor-form-title">{SUPERVISOR_DIALOG[supervisorModal.mode].title}</h2>
              </div>
              <button type="button" className={styles.closeButton} onClick={closeSupervisorModal} disabled={saving} aria-label="Close">
                <X size={19} aria-hidden="true" />
              </button>
            </header>
            <form onSubmit={handleSupervisorSubmit}>
              <div className={styles.modalBody}>
                {formError && <p className={styles.formError} role="alert"><AlertCircle size={15} />{formError}</p>}
                {supervisorModal.mode === 'replace' && (
                  <p className={styles.replacementNote}>
                    The current assignment will end and stay in history. The supervisor keeps access if they have a separate active deployment affiliation.
                  </p>
                )}
                {supervisorModal.mode === 'restore' ? (
                  <label className={styles.field}>
                    <span>Former workplace supervisor</span>
                    <select value={restoreUserId} onChange={(event) => setRestoreUserId(event.target.value)} required data-initial-focus="">
                      <option value="" disabled>Select a supervisor</option>
                      {supervisorModal.formerSupervisors.map((entry) => (
                        <option key={entry.user_id} value={entry.user_id}>{supervisorName(entry)} ({entry.email})</option>
                      ))}
                    </select>
                    <small>A deactivated account receives fresh activation credentials by email.</small>
                  </label>
                ) : (
                  <div className={styles.formGrid}>
                    <label className={styles.field}>
                      <span>Full Name *</span>
                      <input value={supervisorForm.fullName} onChange={(event) => setSupervisorForm((form) => ({ ...form, fullName: event.target.value }))} maxLength={200} autoComplete="name" required />
                    </label>
                    <label className={styles.field}>
                      <span>Email Address *</span>
                      <input type="email" value={supervisorForm.email} onChange={(event) => setSupervisorForm((form) => ({ ...form, email: event.target.value }))} maxLength={255} autoComplete="email" required />
                    </label>
                    <label className={styles.field}>
                      <span>Contact Number</span>
                      <input type="tel" value={supervisorForm.phone} onChange={(event) => setSupervisorForm((form) => ({ ...form, phone: event.target.value }))} maxLength={50} autoComplete="tel" />
                    </label>
                  </div>
                )}
                {['assign', 'replace'].includes(supervisorModal.mode) && (
                  <p className={styles.replacementNote}>
                    A temporary password will be emailed. The supervisor must accept the Terms and Agreement and set a permanent password before accessing the dashboard.
                  </p>
                )}
              </div>
              <footer className={styles.modalFooter}>
                <button type="button" className={styles.secondaryButton} onClick={closeSupervisorModal} disabled={saving}>Cancel</button>
                <button type="submit" className={styles.primaryButton} disabled={saving || (supervisorModal.mode === 'restore' && !restoreUserId)}>
                  <Save size={16} aria-hidden="true" />
                  {saving ? 'Saving...' : SUPERVISOR_DIALOG[supervisorModal.mode].submit}
                </button>
              </footer>
            </form>
        </InstitutionDialog>
      )}

      {hoursModal && (
        <InstitutionDialog titleId="hours-form-title" opener={hoursModal.opener} onClose={closeHoursModal}>
            <header className={styles.modalHeader}>
              <div>
                <p className={styles.eyebrow}>Global setting</p>
                <h2 id="hours-form-title">Work Immersion Required Hours</h2>
              </div>
              <button type="button" className={styles.closeButton} onClick={closeHoursModal} disabled={saving} aria-label="Close">
                <X size={19} aria-hidden="true" />
              </button>
            </header>
            <form onSubmit={handleHoursSubmit}>
              <div className={styles.modalBody}>
                {formError && <p className={styles.formError} role="alert"><AlertCircle size={15} />{formError}</p>}
                <p>This setting applies to <strong>all partner institutions</strong>. Changing it will affect new deployment proposals and immersion periods.</p>
                <label className={styles.field}>
                  <span>Required Hours *</span>
                  <input
                    type="number"
                    value={hoursForm.required_hours}
                    onChange={(event) => setHoursForm({ required_hours: Math.max(1, Math.min(1000, Number(event.target.value))) })}
                    min="1"
                    max="1000"
                    required
                    data-initial-focus=""
                  />
                  <small>Default is 80 hours. Minimum 1, maximum 1000.</small>
                </label>
              </div>
              <footer className={styles.modalFooter}>
                <button type="button" className={styles.secondaryButton} onClick={closeHoursModal} disabled={saving}>Cancel</button>
                <button type="submit" className={styles.primaryButton} disabled={saving}>
                  <Save size={16} aria-hidden="true" />
                  {saving ? 'Saving...' : 'Update Hours'}
                </button>
              </footer>
            </form>
        </InstitutionDialog>
      )}
    </div>
  );
}
