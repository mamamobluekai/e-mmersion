import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Building2, ContactRound, Pencil, X } from 'lucide-react';
import { getWorkplaceProfile, saveWorkplaceProfile } from '../../../api/supervisorApi';
import CompanyAddressField from '../../../components/shared/CompanyAddressField';
import InstitutionCoverEditor from './InstitutionCoverEditor';
import styles from './SupervisorWorkplaceProfile.module.css';

const supervisorFields = [
  { name: 'office_hours', label: 'Office hours', maxLength: 160, placeholder: 'Monday to Friday, 9 AM to 4 PM' },
  { name: 'professional_bio', label: 'Professional bio', maxLength: 1000, multiline: true },
];
const institutionFields = [
  { name: 'name', label: 'Institution name', maxLength: 255, required: true },
  { name: 'industry', label: 'Industry', maxLength: 120, required: true },
  { name: 'address', label: 'Address', maxLength: 2000, multiline: true, rows: 2, required: true },
  { name: 'description', label: 'Description', maxLength: 2500, multiline: true },
];
const institutionExtras = [
  { name: 'workplace_website', label: 'Website', maxLength: 255, type: 'url', placeholder: 'https://example.org' },
  { name: 'immersion_notes', label: 'Work immersion notes', maxLength: 1000, multiline: true },
];

function ProfileCard({ title, Icon, rows, record, sections, institutionId }) {
  const fields = sections.flatMap((section) => section.fields);
  const initial = Object.fromEntries(fields.map(({ name }) => [name, record[name] ?? '']));
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const editButton = useRef(null);
  const dialogRef = useRef(null);
  const dirty = fields.some(({ name }) => saved[name] !== draft[name]);

  function changeField(name, value) {
    setDraft((current) => ({ ...current, [name]: value }));
    setFeedback(null);
  }

  useLayoutEffect(() => {
    if (!editing) return;
    const dialog = dialogRef.current;
    const opener = editButton.current;
    dialog.showModal();
    dialog.querySelector('input, textarea')?.focus();
    return () => {
      dialog.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [editing]);

  function cancelEditing() {
    if (busy) return;
    setFeedback(null);
    setEditing(false);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!editing || !dirty || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const details = institutionId == null ? draft : Object.fromEntries(
        Object.entries(draft).filter(([name, value]) => value !== saved[name])
      );
      const response = await saveWorkplaceProfile(details, institutionId);
      const updated = institutionId == null ? response.supervisor : response.institution;
      const values = Object.fromEntries(fields.map(({ name }) => [name, updated[name] ?? '']));
      setDraft(values);
      setSaved(values);
      setFeedback({ message: 'Details saved.' });
      setEditing(false);
    } catch (error) {
      setFeedback({ message: error.message, error: true });
    } finally {
      setBusy(false);
    }
  }

  const headingId = institutionId == null ? 'supervisor-profile' : 'institution-profile';
  return (
    <section className={styles.card} aria-labelledby={headingId}>
      <header className={styles.cardHeader}>
        <span className={styles.icon}><Icon size={22} aria-hidden="true" /></span>
        <div>
          <h2 id={headingId}>{title}</h2>
        </div>
        <button type="button" ref={editButton} className={styles.edit} aria-haspopup="dialog"
          aria-label={`Edit ${title.toLowerCase()}`} onClick={() => {
            setDraft(saved);
            setFeedback(null);
            setEditing(true);
          }}>
          <Pencil size={16} aria-hidden="true" /> Edit
        </button>
      </header>
      {institutionId != null && <InstitutionCoverEditor institution={record} />}
      {rows && <dl className={styles.details}>
        {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || 'Not provided'}</dd></div>)}
      </dl>}
      {editing && <dialog ref={dialogRef} className={styles.modal} data-institution={institutionId != null}
        aria-labelledby={headingId + '-edit'} onCancel={(event) => {
          event.preventDefault();
          cancelEditing();
        }}>
        <header className={styles.modalHeader}>
          <h2 id={headingId + '-edit'}>Edit {title.toLowerCase()}</h2>
          <button type="button" className={styles.close} aria-label="Close edit form" disabled={busy} onClick={cancelEditing}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        <form onSubmit={handleSubmit} className={styles.form}>
          <div className={styles.modalBody}>
            {sections.map(({ label: sectionLabel, fields: sectionFields }) => <fieldset key={sectionLabel} disabled={busy}>
              <legend>{sectionLabel}</legend>
              <div className={styles.fields}>
                {sectionFields.map(({ name, label, multiline, rows = 4, type = 'text', required, ...attributes }) => {
                  if (name === 'address') return (
                    <CompanyAddressField key={name} value={draft.address} required={Boolean(saved.address)}
                      className={styles.addressField} suggestionClassName={styles.secondary}
                      onChange={(value) => changeField('address', value)} />
                  );
                  const control = {
                    ...attributes,
                    required,
                    value: draft[name],
                    onChange: (event) => changeField(name, event.target.value),
                  };
                  return <label key={name} data-wide={Boolean(multiline || type === 'url')}>{label}
                    {multiline ? <textarea {...control} rows={rows} /> : <input {...control} type={type} />}
                  </label>;
                })}
              </div>
            </fieldset>)}
            {feedback?.error && <p className={styles.error} role="alert">{feedback.message}</p>}
          </div>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} disabled={busy} onClick={cancelEditing}>Cancel</button>
            <button type="submit" disabled={!dirty || busy}>{busy ? 'Saving…' : 'Save changes'}</button>
          </div>
        </form>
      </dialog>}
      {sections.map(({ label, fields: sectionFields }) => (
        <div className={styles.summary} key={label}>
          <h3>{label}</h3>
          <dl className={styles.details}>
            {sectionFields.map(({ name, label: fieldLabel, multiline, type }) => (
              <div key={name} data-wide={Boolean(multiline || type === 'url')}>
                <dt>{fieldLabel}</dt>
                <dd>{saved[name] || 'Not provided'}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
      {feedback && !feedback.error && <p className={styles.success} role="status">{feedback.message}</p>}
    </section>
  );
}

export default function SupervisorWorkplaceProfile() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    getWorkplaceProfile(controller.signal)
      .then((profile) => { if (!controller.signal.aborted) setData(profile); })
      .catch((error) => { if (!controller.signal.aborted) setLoadError(error.message); });
    return () => controller.abort();
  }, [attempt]);

  const { supervisor, institution } = data ?? {};
  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <span className={styles.pageIcon}><ContactRound size={25} aria-hidden="true" /></span>
        <h1>Workplace Profiles</h1>
        <p>View your workplace records and add details about your role and partner institution.</p>
      </header>
      {loadError ? <div className={styles.state}>
        <p className={styles.error} role="alert">{loadError}</p>
        <button type="button" className={styles.secondary} onClick={() => {
          setLoadError('');
          setAttempt((value) => value + 1);
        }}>Try again</button>
      </div> : !data ? <p role="status">Loading workplace profiles…</p> : (
        <div className={styles.grid}>
          {institution ? <ProfileCard key={institution.id} title="Partner Institution Profile" Icon={Building2}
            record={institution} institutionId={institution.id}
            sections={[{ label: 'Institution details', fields: institutionFields }, { label: 'Website and immersion notes', fields: institutionExtras }]} /> : (
            <section className={`${styles.card} ${styles.state}`}>
              <h2>Partner Institution Profile</h2>
              <p>Your coordinator needs to assign you to a partner institution before you can add its details.</p>
            </section>
          )}
          <ProfileCard title="Supervisor Profile" Icon={ContactRound} record={supervisor}
            sections={[{ label: 'Professional details', fields: supervisorFields }]}
            rows={[
              ['Name', [supervisor.first_name, supervisor.last_name].filter(Boolean).join(' ')],
              ['Account email', supervisor.email],
              ['Designation', supervisor.designation],
              ['Department', supervisor.department],
            ]} />
        </div>
      )}
    </div>
  );
}
