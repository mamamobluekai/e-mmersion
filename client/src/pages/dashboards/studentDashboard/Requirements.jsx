import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  getMyRequirements,
  updateMyRequirements,
  updateMyPartnerPreference,
  submitMyRequirements,
  uploadMyDocument,
  deleteMyDocument,
} from '../../../api/studentApi';
import { ArrowRight, Camera, CheckCircle2, Circle, CircleAlert } from 'lucide-react';
import RequirementCamera from './RequirementCamera';
import styles from './Requirements.module.css';

const SECTION_META = {
  personal: {
    label: 'Personal Information',
    shortLabel: 'Personal',
  },
  guardian: {
    label: 'Guardian & Emergency',
    shortLabel: 'Guardian',
  },
  medical: {
    label: 'Medical Documents',
    shortLabel: 'Medical',
  },
  academic: {
    label: 'Academic Documents',
    shortLabel: 'Academic',
  },
};

const STAFF_MANAGED_FIELDS = new Set(['student_number', 'first_name', 'middle_name', 'last_name', 'email', 'section', 'track_strand', 'school']);
const MAX_REQUIREMENT_PHOTOS = 2;
const MAX_REQUIREMENT_PHOTO_BYTES = 10 * 1024 * 1024;

// Philippine mobile numbers: 09XXXXXXXXX. Whatever is typed or pasted, the
// stored value is reduced to those 11 digits - spaces, dashes, brackets and a
// +63/63 country code are dropped, and a bare 9XXXXXXXXX gains its leading zero.
const PHONE_MAX = 11;
const PHONE_PATTERN = /^09\d{9}$/;

const normalizePhoneInput = (value) => {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('63') && digits.length > 10) digits = digits.slice(2);
  if (digits.length === 10 && digits.startsWith('9')) digits = `0${digits}`;
  return digits.slice(0, PHONE_MAX);
};

// What is wrong with the number, in words. A blank field is not a problem here:
// the required-field check reports that.
const phoneProblem = (value) => {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const digits = normalizePhoneInput(raw);
  if (digits.length < PHONE_MAX) {
    return `incomplete: ${digits.length} of ${PHONE_MAX} digits`;
  }
  if (!PHONE_PATTERN.test(digits)) return 'must start with 09 (e.g. 09171234567)';
  return null;
};

const PHONE_FIELDS = [
  'contact_number',
  'guardian_contact',
  'emergency_contact_number',
];

// Suffix is picked from a list, not typed, so the stored value stays one of
// these. "None" is the default and is stored as an empty string: the name
// builders join first/middle/last/suffix and drop the empty part.
const SUFFIX_OPTIONS = ['', 'Jr.', 'Sr.'];

// "November 15, 2026" rather than the locale's numeric 11/15/2026, which is
// hard to read at a glance.
const formatDate = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
};

const PHONE_LABELS = {
  contact_number: 'Contact Number',
  guardian_contact: 'Guardian Contact',
  emergency_contact_number: 'Emergency Contact Number',
};

// Whole-number fields: digits only, so letters/decimals can never be entered.
const MIN_AGE = 1;

const INT_FIELDS = {
  age: { label: 'Age', min: MIN_AGE, max: 120, placeholder: '18' },
};

// What is wrong with the value, in words, so both the field hint and the save
// guard say the same specific thing. An empty field is not a problem here: the
// required-field check reports that.
const intProblem = (field, value) => {
  const config = INT_FIELDS[field];
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return `${config.label} must be a whole number`;
  const n = Number(trimmed);
  if (n < config.min) return `${config.label} must be ${config.min} or above`;
  if (n > config.max) return `${config.label} must be ${config.max} or below`;
  return null;
};

function UploadErrorDialog({ errors, onDismiss }) {
  const dialog = useRef(null);
  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  return (
    <dialog ref={dialog} className={`${styles.modalCard} ${styles.errorDialog}`} role="alertdialog"
      aria-labelledby="requirement-upload-error-title" aria-describedby="requirement-upload-error-text" onClose={onDismiss}>
      <h3 id="requirement-upload-error-title" className={styles.modalTitle}>Photo upload problem</h3>
      <div id="requirement-upload-error-text">
        {errors.map((message) => <p key={message} className={styles.modalText}>{message}</p>)}
      </div>
      <form method="dialog" className={styles.modalActions}>
        <button className={styles.btn} type="submit">OK</button>
      </form>
    </dialog>
  );
}

function Requirements({ checklistOnly = false }) {
  const [searchParams] = useSearchParams();
  const requestedSection = searchParams.get('section');
  const requestedRequirement = searchParams.get('requirement');
  const [data, setData] = useState(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [formEdits, setFormEdits] = useState({});
  const [partnerInstitutions, setPartnerInstitutions] = useState([]);
  const [activeTab, setActiveTab] = useState(() =>
    Object.hasOwn(SECTION_META, requestedSection) ? requestedSection : 'personal'
  );
  const [saving, setSaving] = useState(false);
  const [savingPreference, setSavingPreference] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState({});
  const pendingUploads = useRef(new Set());
  const [uploadRefresh, setUploadRefresh] = useState(null);
  const [uploadFile, setUploadFile] = useState({});
  const [uploadErrors, setUploadErrors] = useState([]);
  const [deleting, setDeleting] = useState(null);
  const [phoneErrors, setPhoneErrors] = useState({});
  const [intErrors, setIntErrors] = useState({});
  // Which phone fields have been left, so a half-typed number is not flagged
  // until the student has finished with it.
  const [phoneTouched, setPhoneTouched] = useState({});
  // The uploaded document a removal is waiting on, if any.
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [cameraItem, setCameraItem] = useState(null);
  const formBusy = saving || submitting || savingPreference;
  const uploadsPending = Object.values(uploading).some(Boolean);
  const documentBusy = Boolean(uploadRefresh || deleting || uploadsPending);
  const uploadLocked = formBusy || Boolean(uploadRefresh || deleting);

  // Live-check every phone field. The message says what is actually wrong - an
  // all-digit number of the wrong length used to read as "numbers only", which
  // is what made a correctly typed number look rejected.
  const validatePhone = (field, value) => {
    const problem = phoneProblem(value);
    setPhoneErrors((prev) => {
      if (!problem && !(field in prev)) return prev;
      if (problem && prev[field] === problem) return prev;
      const next = { ...prev };
      if (problem) next[field] = problem;
      else delete next[field];
      return next;
    });
    return !problem;
  };

  useEffect(() => {
    let cancelled = false;
    async function init() {
      setError('');
      setMessage('');
      try {
        const reqResult = await getMyRequirements();
        if (!cancelled) {
          setData(reqResult);
          setPartnerInstitutions(reqResult.partnerInstitutions || []);
        }
      } catch (err) {
        if (!cancelled) setError(err.message || 'Could not load your requirements.');
      }
    }
    init();
    return () => { cancelled = true; };
  }, [loadAttempt]);

  const requirementsLoaded = Boolean(data);
  useEffect(() => {
    if (checklistOnly || !requirementsLoaded || !requestedRequirement || activeTab !== requestedSection) return;
    document.getElementById(`requirement-${requestedRequirement}`)?.scrollIntoView({ block: 'nearest' });
  }, [checklistOnly, requirementsLoaded, requestedRequirement, requestedSection, activeTab]);

  const student = { ...data?.student, ...formEdits };
  const submission = data?.submission || {};
  const documents = data?.documents || [];
  const progress = data?.progress ?? 0;
  const sections = data?.sections || {};

  // Anything outside the suffix list (rows saved before it became a dropdown)
  // reads as None.
  const suffixValue = SUFFIX_OPTIONS.includes(student.suffix) ? student.suffix : '';

  // Status wording and colour, shared with the coordinator's vocabulary. Older
  // rows still carry "Pending Review" / "Under Review" / "Rejected".
  const statusLabel = (status) => {
    switch (String(status || '').toLowerCase()) {
      case 'approved':
        return 'Approved';
      case 'hold':
        return 'On Hold';
      case 'needs revision':
        return 'Needs Revision';
      case 'rejected':
        return 'Rejected';
      case 'under review':
        return 'Under Review';
      case 'resubmitted - awaiting review':
        return 'Resubmitted — Awaiting Review';
      default:
        return 'Pending';
    }
  };

  const statusBadgeClass = (status) => {
    const value = String(status || '').toLowerCase();
    if (value === 'approved') return styles.badgeVerified;
    if (value === 'hold' || value === 'needs revision' || value === 'rejected') {
      return styles.badgeReview;
    }
    if (value === 'resubmitted - awaiting review') return styles.badgeReview;
    return styles.badgePending;
  };

  // Every active requirement with whether the student has satisfied it. File
  // requirements are done when uploaded; form requirements (Personal
  // Information, Guardian & Emergency) when their fields are filled in, so the
  // counter below reaches 100% without an upload for them.
  const requirementStatuses = data?.requirementStatuses || [];
  const legacyRevisionDocuments = data?.revisionDocuments || [];
  const requirementStatusByCode = new Map(
    requirementStatuses.map((status) => [String(status.code || '').toLowerCase(), status])
  );
  const revisionDocuments = [
    ...legacyRevisionDocuments,
    ...requirementStatuses
      .filter((status) => status.requirement_status === 'NEEDS REVISION')
      .filter((status) => !legacyRevisionDocuments.some((doc) => (
        String(doc.code || '').toLowerCase() === String(status.code || '').toLowerCase()
      )))
      .map((status) => ({
        id: status.id,
        code: status.code,
        name: status.name,
        section: status.section,
      })),
  ];
  const requirementSummary = data?.requirementSummary || null;
  const totalRequirements = requirementSummary?.total ?? requirementStatuses.length;
  const completedRequirements = requirementSummary?.completed ?? requirementStatuses.filter((item) => item.completed).length;
  const missingRequirements =
    requirementSummary?.missing ?? totalRequirements - completedRequirements;

  /**
   * Fields a form requirement is still missing, rechecked against what is
   * currently typed so the notice empties as the student fills the form in. File
   * requirements have no fields, so the server's list is used as-is.
   */
  const missingFieldsFor = (status) => {
    const fields = status.fields || [];
    if (fields.length === 0) return status.missing_fields || [];
    return fields
      .filter((field) => !String(student[field.key] ?? '').trim())
      .map((field) => field.label);
  };

  // Whether a requirement reads as satisfied right now. Form requirements follow
  // the fields on screen; the server's verdict still decides whether submitting
  // is allowed.
  const isSatisfied = (status) =>
    status.input_type === 'form' ? missingFieldsFor(status).length === 0 : !!status.completed;

  const missingInSection = (section) =>
    requirementStatuses.filter((status) => status.section === section && !isSatisfied(status)).length;

  // Maroon progress, turning gold then green as the uploads complete.
  const progressColor =
    progress >= 100
      ? 'linear-gradient(90deg, #15803d 0%, #27a35a 100%)'
      : progress >= 50
        ? 'linear-gradient(90deg, #8b1e2d 0%, #b8394f 100%)'
        : 'linear-gradient(90deg, #b3872c 0%, #d4af6a 100%)';

  // Age accepts digits only; anything else is flagged.
  const validateInt = (field, value) => {
    const raw = String(value ?? '');
    // Drop invalid characters as they are typed so the box stays clean.
    const cleaned = raw.replace(/\D/g, '');
    setFormEdits((prev) => ({ ...prev, [field]: cleaned }));

    // An invalid age is flagged as soon as it is typed, not only after saving.
    const problem = intProblem(field, cleaned);
    setIntErrors((prev) => {
      if (!problem && !(field in prev)) return prev;
      if (problem && prev[field] === problem) return prev;
      const next = { ...prev };
      if (problem) next[field] = problem;
      else delete next[field];
      return next;
    });
    return !problem;
  };

  const intFieldProps = (field) => {
    const config = INT_FIELDS[field];
    const error = intErrors[field];
    return {
      value: student[field] ?? '',
      onChange: (e) => validateInt(field, e.target.value),
      placeholder: config.placeholder,
      inputMode: 'numeric',
      'aria-invalid': !!error,
      'aria-describedby': error ? `${field}-error` : undefined,
      className: error ? `${styles.input} ${styles.inputError}` : styles.input,
    };
  };

  const intErrorText = (field) => {
    const problem = intErrors[field];
    if (!problem) return null;
    return (
      <div className={styles.fieldError} id={`${field}-error`}>
        {problem}
      </div>
    );
  };

  const handleFieldChange = (field, value) => {
    setFormEdits((prev) => ({ ...prev, [field]: value }));
    if (PHONE_FIELDS.includes(field)) validatePhone(field, value);
  };

  // Shared props for the three phone inputs: digits only, numeric keypad.
  const phoneFieldProps = (field) => {
    const error = phoneErrors[field];
    return {
      value: normalizePhoneInput(student[field]),
      onChange: (e) => handleFieldChange(field, normalizePhoneInput(e.target.value)),
      onBlur: () => setPhoneTouched((prev) => (prev[field] ? prev : { ...prev, [field]: true })),
      placeholder: '09XXXXXXXXX',
      inputMode: 'numeric',
      maxLength: PHONE_MAX,
      'aria-invalid': !!error,
      'aria-describedby': error ? `${field}-error` : undefined,
      className: error ? `${styles.input} ${styles.inputError}` : styles.input,
    };
  };

  const phoneErrorText = (field) => {
    const problem = phoneErrors[field];
    if (!problem) return null;
    // Quiet until the student leaves the field or the number is complete: an
    // error under a half-typed number reads as a rejection.
    const digits = normalizePhoneInput(student[field]).length;
    if (!phoneTouched[field] && digits < PHONE_MAX) return null;
    return (
      <div className={styles.fieldError} id={`${field}-error`}>
        {problem}
      </div>
    );
  };

  // Any phone or whole-number field still holding an invalid value blocks
  // saving and submitting, so bad data never reaches the server.
  const invalidPhoneField = PHONE_FIELDS.find((f) => phoneErrors[f]);
  const invalidIntField = Object.keys(INT_FIELDS).find((f) => intErrors[f]);

  const guardFields = () => {
    if (invalidPhoneField) {
      return `${PHONE_LABELS[invalidPhoneField]} ${phoneErrors[invalidPhoneField]}.`;
    }
    if (invalidIntField) {
      return `${intErrors[invalidIntField]}.`;
    }
    return null;
  };

  const saveForm = async () => {
    const phoneValues = PHONE_FIELDS.reduce(
      (acc, field) => ({ ...acc, [field]: normalizePhoneInput(student[field]) }),
      {}
    );
    const result = await updateMyRequirements({
      ...Object.fromEntries(Object.entries(student).filter(([field]) => !STAFF_MANAGED_FIELDS.has(field))),
      ...phoneValues,
      suffix: suffixValue,
    });
    setData((prev) => ({ ...prev, ...result }));
    setFormEdits({});
    return result;
  };

  const handleSave = async () => {
    const blocked = guardFields();
    if (blocked) {
      setError(blocked);
      return;
    }
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const result = await saveForm();
      const correctedForm = requirementStatuses.some((status) => {
        const code = String(status.code || '').toLowerCase();
        const previousStatus = String(status.requirement_status || '').toUpperCase();
        const nextStatus = result.requirementStatuses?.find(
          (updatedStatus) => String(updatedStatus.code || '').toLowerCase() === code
        )?.requirement_status;
        return (
          status.input_type === 'form' &&
          (previousStatus === 'NEEDS REVISION' || revisionCodes.has(code)) &&
          nextStatus === 'RESUBMITTED - AWAITING REVIEW'
        );
      });
      setMessage(
        isSubmitted
          ? correctedForm
            ? 'Corrected form sent back for review.'
            : 'No changes were made to a requirement marked Needs Revision.'
          : 'Progress saved automatically.'
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async () => {
    const blocked = guardFields();
    if (blocked) {
      setError(blocked);
      return;
    }
    setSubmitting(true);
    setError('');
    setMessage('');
    try {
      const saved = Object.keys(formEdits).length ? await saveForm() : null;
      if ((saved?.requirementSummary?.missing ?? missingRequirements) > 0) {
        const outstanding = (saved?.requirementStatuses ?? requirementStatuses)
          .filter((status) => !status.completed)
          .map((status) => status.name);
        setError(
          outstanding.length > 0
            ? `Complete every required section before submitting. Still missing: ${outstanding.join(', ')}.`
            : 'Complete every required section before submitting.'
        );
        return;
      }
      const result = await submitMyRequirements();
      setData((prev) => ({ ...prev, ...result }));
      setMessage(result.message);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const refreshAfterUploads = async () => {
    setUploadRefresh('loading');
    try {
      const latest = await getMyRequirements();
      setData(latest);
      setPartnerInstitutions(latest.partnerInstitutions || []);
      setUploading({});
      setUploadRefresh(null);
    } catch {
      setUploadRefresh('failed');
      showUploadError('Could not refresh the uploaded photos. Select Try again to check which photos were saved.');
    }
  };

  const handleUpload = async (docCode) => {
    const files = uploadFile[docCode];
    if (!files?.length || uploadLocked || uploading[docCode] || pendingUploads.current.has(docCode)) return;
    pendingUploads.current.add(docCode);
    setUploading((prev) => ({ ...prev, [docCode]: 'uploading' }));
    setError('');
    setMessage('');
    try {
      const result = await uploadMyDocument(files, docCode);
      setMessage(result.message || 'Photos uploaded successfully.');
      setUploadFile((p) => ({ ...p, [docCode]: null }));
    } catch (err) {
      const name = requirementStatusByCode.get(docCode)?.name || 'Requirement';
      showUploadError(`${name}: ${err.message || 'Could not upload the selected photos. Please try again.'}`);
    } finally {
      pendingUploads.current.delete(docCode);
      setUploading((prev) => ({ ...prev, [docCode]: 'finished' }));
      // Each upload returns a snapshot that can arrive after a newer one.
      if (pendingUploads.current.size === 0) void refreshAfterUploads();
    }
  };

  const handleDelete = (doc) => {
    if (!doc || documentBusy || formBusy) return;
    setError('');
    setMessage('');
    // A confirmation panel, not a browser pop-up: the row stays readable behind
    // it and the student sees which file is about to go.
    setConfirmRemove(doc);
  };

  const confirmRemoveFile = async () => {
    const doc = confirmRemove;
    if (!doc || documentBusy || formBusy) return;
    setConfirmRemove(null);
    setDeleting(doc.id);
    setError('');
    try {
      const result = await deleteMyDocument(doc.id);
      setData((prev) => ({
        ...prev,
        ...result,
        documents: result.documents || prev.documents.filter((d) => d.id !== doc.id),
      }));
      setMessage('Document removed.');
    } catch (err) {
      setError(err.message);
    } finally {
      setDeleting(null);
    }
  };

  const showUploadError = (message) => {
    setUploadErrors((current) => current.includes(message) ? current : [...current, message]);
  };

  const selectFiles = (docCode, files) => {
    if (!files.length) return;
    if (files.length > MAX_REQUIREMENT_PHOTOS) {
      showUploadError('Select up to two photos per requirement.');
      return;
    }
    const invalid = files.find((file) => !/\.(png|jpe?g)$/i.test(file.name) ||
      (file.type && !['image/png', 'image/jpeg'].includes(file.type.toLowerCase())));
    if (invalid) {
      showUploadError(`${invalid.name}: Choose a PNG or JPG photo.`);
      return;
    }
    const oversized = files.find((file) => file.size > MAX_REQUIREMENT_PHOTO_BYTES);
    if (oversized) {
      showUploadError(`${oversized.name}: Each photo must be 10 MB or smaller.`);
      return;
    }
    setError('');
    setUploadFile((p) => ({ ...p, [docCode]: files }));
  };

  const handleFileChange = (docCode, e) => {
    selectFiles(docCode, Array.from(e.target.files));
    e.target.value = '';
  };

  const docsBySection = (section) => {
    return requirementStatuses
      .filter((item) => (item.section || 'academic') === section && item.input_type === 'file')
      .map((type) => ({
        ...type,
        docs: documents.filter((sd) => sd.code === type.code),
      }));
  };

  const renderDocItem = (item) => {
    const docs = item.docs;
    // Per document, so several files can be uploading at once and each keeps its
    // own spinner.
    const isUploadingDoc = uploading[item.code] === 'uploading';
    const currentFiles = uploadFile[item.code] || [];
    const hasExisting = docs.length > 0;
    const code = String(item.code || '').toLowerCase();
    const status = item.requirement_status ||
      (revisionCodes.has(code) ? 'NEEDS REVISION' : (hasExisting ? 'PENDING' : null));
    const needsRevision = status === 'NEEDS REVISION';
    const canEditRequirement = item.can_upload && !uploadLocked;
    const canPickFile = canEditRequirement && !uploading[item.code];
    const feedback = needsRevision && (item.requirement_feedback || docs[0]?.remarks);

    return (
      <div
        key={item.code}
        id={`requirement-${item.code}`}
        className={`${styles.docItem} ${needsRevision ? styles.docItemRevision : ''}`}
      >
        <div className={styles.docInfo}>
          <div className={styles.docName}>
            {item.name}
            {needsRevision && <span className={styles.revisionTag}>Needs revision</span>}
          </div>
          <div className={styles.docMeta}>
            {hasExisting ? `Uploaded: ${docs.map((doc) => doc.original_name || doc.document_name).join(', ')}` : 'Not uploaded'}
          </div>
          {currentFiles.length > 0 && (
            <div className={styles.docMeta}>
              Selected: {currentFiles.map((file) => file.name).join(', ')}
              {hasExisting && ' · This selection replaces the current upload.'}
            </div>
          )}
          {feedback && <div className={styles.feedbackNotice}>
            <strong>Teacher feedback</strong>
            <p>{feedback}</p>
          </div>}
        </div>
        <div className={styles.docActions}>
          {hasExisting ? (
            <>
              <span className={`${styles.badge} ${statusBadgeClass(status)}`}>
                {statusLabel(status)}
              </span>
              {docs.map((doc, index) => (
                <div key={doc.id} className={styles.docFileActions}>
                {doc.cloudinary_url && (
                <a
                  className={styles.btnGhost}
                  href={doc.cloudinary_url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`View ${doc.original_name || doc.document_name || 'uploaded file'}`}
                >
                  {docs.length > 1 ? `View ${index + 1}` : 'View'}
                </a>
                )}
                {canEditRequirement && needsRevision && (
                  <button type="button" className={styles.btnDanger} disabled={documentBusy}
                    onClick={() => handleDelete(doc)} aria-label={`Remove ${doc.original_name || doc.document_name || 'uploaded file'}`}>
                    {deleting === doc.id ? 'Removing...' : docs.length > 1 ? `Remove ${index + 1}` : 'Remove'}
                  </button>
                )}
                </div>
              ))}
            </>
          ) : null}
          {canEditRequirement && (
            <>
            <button
              className={styles.btnSuccess}
              disabled={!canPickFile || !currentFiles.length}
              onClick={() => handleUpload(item.code)}
              aria-busy={isUploadingDoc}
            >
              {isUploadingDoc ? (
                <>
                  <span className={styles.spinnerSm} aria-hidden="true" />
                  Uploading...
                </>
              ) : (
                needsRevision ? 'Upload Corrected Photos' : hasExisting ? 'Replace Photos' : 'Upload'
              )}
            </button>
            </>
          )}
          <span className={styles.filePicker}>
            {/* The caption lives on a label so it can say "Edit File" once a file
                is attached - a native file input always reads "Choose File". */}
            <input
              id={`requirement-file-${item.code}`}
              className={styles.fileInput}
              type="file"
              multiple
              accept=".png,.jpg,.jpeg,image/png,image/jpeg"
              onChange={(e) => handleFileChange(item.code, e)}
              disabled={!canPickFile}
            />
            <label
              htmlFor={`requirement-file-${item.code}`}
              className={[
                styles.fileButton,
                currentFiles.length ? styles.fileButtonEdit : '',
                !canPickFile ? styles.fileButtonDisabled : '',
              ]
                .filter(Boolean)
                .join(' ')}
              title="Select one or two photos"
            >
              {currentFiles.length ? 'Change Selection' : 'Choose Photos (up to 2)'}
            </label>
          </span>
          <button
            type="button"
            className={styles.cameraButton}
            disabled={!canPickFile || currentFiles.length >= MAX_REQUIREMENT_PHOTOS}
            onClick={() => setCameraItem(item)}
          >
            <Camera size={17} aria-hidden="true" />
            <span>Take Photo</span>
          </button>
        </div>
      </div>
    );
  };

  const savePreference = async () => {
    setSavingPreference(true);
    setError('');
    setMessage('');
    try {
      const saved = await updateMyPartnerPreference(student.preferred_partner_institution_id || null);
      setData((current) => ({ ...current, student: { ...current.student, ...saved } }));
      setFormEdits((current) => {
        const remaining = { ...current };
        delete remaining.preferred_partner_institution_id;
        return remaining;
      });
      setMessage('Preferred partner institution saved.');
    } catch (failure) {
      setError(failure.message);
    } finally {
      setSavingPreference(false);
    }
  };

  const renderPersonalForm = () => {
    const lockFields = saving || submitting || !canEditFormRequirement('personal_information');
    return (
      <div id="requirement-personal_information" className={styles.grid2}>
      {renderFormRevisionFeedback('personal_information')}
      <p className={styles.identityNote}>Contact your administrator to correct your Student ID, name, email, section, or strand.</p>
      <div className={styles.field}>
        <label htmlFor="requirements-student-id">Student ID <span className={styles.requiredDiamond}>*</span></label>
        <input
          id="requirements-student-id"
          className={styles.input}
          value={student.student_number ?? ''}
          readOnly
        />
      </div>
      <div className={styles.field}>
        <label htmlFor="requirements-first-name">First Name <span className={styles.requiredDiamond}>*</span></label>
        <input
          id="requirements-first-name"
          className={styles.input}
          value={student.first_name || ''}
          readOnly
        />
      </div>
      <div className={styles.field}>
        <label htmlFor="requirements-middle-name">Middle Name <span className={styles.requiredDiamond}>*</span></label>
        <input
          id="requirements-middle-name"
          className={styles.input}
          value={student.middle_name || ''}
          readOnly
        />
      </div>
      <div className={styles.field}>
        <label htmlFor="requirements-last-name">Last Name <span className={styles.requiredDiamond}>*</span></label>
        <input
          id="requirements-last-name"
          className={styles.input}
          value={student.last_name || ''}
          readOnly
        />
      </div>
      <div className={styles.field}>
        <label>Suffix</label>
        <select
          className={styles.select}
          value={suffixValue}
          onChange={(e) => handleFieldChange('suffix', e.target.value)}
          disabled={lockFields}
          style={{ width: '100%' }}
        >
          <option value="">None</option>
          <option value="Jr.">Jr.</option>
          <option value="Sr.">Sr.</option>
        </select>
      </div>
      <div className={styles.field}>
        <label>Gender <span className={styles.requiredDiamond}>*</span></label>
        <select
          className={styles.select}
          value={student.gender || ''}
          onChange={(e) => handleFieldChange('gender', e.target.value)}
          disabled={lockFields}
          style={{ width: '100%' }}
        >
          <option value="">Select</option>
          <option value="Male">Male</option>
          <option value="Female">Female</option>
        </select>
      </div>
      <div className={styles.field}>
        <label htmlFor="requirements-special-needs">1. Do you have a disability or special needs?</label>
        <select
          id="requirements-special-needs"
          className={styles.select}
          value={student.has_special_needs === true ? 'yes' : 'no'}
          onChange={(e) => handleFieldChange('has_special_needs', e.target.value === 'yes')}
          disabled={lockFields}
        >
          <option value="no">No</option>
          <option value="yes">Yes</option>
        </select>
      </div>
      <div className={styles.field}>
        <label>Birthdate <span className={styles.requiredDiamond}>*</span></label>
        <input
          className={styles.input}
          type="date"
          value={student.birthdate || ''}
          onChange={(e) => handleFieldChange('birthdate', e.target.value)}
          readOnly={lockFields}
        />
      </div>
      <div className={styles.field}>
        <label>Age <span className={styles.requiredDiamond}>*</span></label>
        <input
          {...intFieldProps('age')}
          readOnly={lockFields}
        />
        {intErrorText('age')}
      </div>
      <div className={styles.field}>
        <label>Contact Number <span className={styles.requiredDiamond}>*</span></label>
        <input
          {...phoneFieldProps('contact_number')}
          readOnly={lockFields}
        />
        {phoneErrorText('contact_number')}
      </div>
      <div className={styles.field}>
        <label htmlFor="requirements-email">Email <span className={styles.requiredDiamond}>*</span></label>
        <input
          id="requirements-email"
          className={styles.input}
          type="email"
          value={student.email || ''}
          readOnly
        />
      </div>
      <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
        <label>Home Address <span className={styles.requiredDiamond}>*</span></label>
        <input
          className={styles.input}
          value={student.home_address || ''}
          onChange={(e) => handleFieldChange('home_address', e.target.value)}
          placeholder="Street, Barangay, City"
          readOnly={lockFields}
        />
      </div>
      {/* Grade Level is not asked for: every work immersion student is
          Grade 12 and the server fills the value in on save. */}
      <div className={styles.field}>
        <label htmlFor="requirements-section">Section Name <span className={styles.requiredDiamond}>*</span></label>
        <input
          id="requirements-section"
          className={styles.input}
          value={student.section || ''}
          readOnly
        />
      </div>
      <div className={styles.field}>
        <label htmlFor="requirements-strand">Track & Strand <span className={styles.requiredDiamond}>*</span></label>
        <input
          id="requirements-strand"
          className={styles.input}
          value={student.track_strand || ''}
          readOnly
        />
      </div>
      <div className={styles.field}>
        <label htmlFor="preferred-partner">Preferred Partner Institution</label>
        <select id="preferred-partner" className={styles.input}
          value={student.preferred_partner_institution_id || ''}
          onChange={(event) => handleFieldChange('preferred_partner_institution_id', event.target.value)}
          disabled={savingPreference || saving || submitting}>
          <option value="">No preference</option>
          {partnerInstitutions.map(({ id, name, is_active }) =>
            <option key={id} value={id} disabled={!is_active}>{name}</option>)}
        </select>
        {!canEditFormRequirement('personal_information') && <button type="button" className={styles.btn} disabled={formBusy || documentBusy}
          onClick={savePreference}>{savingPreference ? 'Saving…' : 'Save preference'}</button>}
      </div>
      <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
        <label>Career Goal <span className={styles.requiredDiamond}>*</span></label>
        <textarea
          className={styles.textarea}
          value={student.career_goal || ''}
          onChange={(e) => handleFieldChange('career_goal', e.target.value)}
          placeholder="Describe your career goal..."
          rows={3}
          readOnly={lockFields}
        />
      </div>
      <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
        <label>Reason for your preference <span className={styles.requiredDiamond}>*</span></label>
        <textarea
          className={styles.textarea}
          value={student.industry_reason || ''}
          onChange={(e) => handleFieldChange('industry_reason', e.target.value)}
          placeholder="Explain what you are looking for in your work immersion placement"
          rows={3}
          readOnly={lockFields}
        />
      </div>
      </div>
    );
  };

  const renderGuardianForm = () => {
    const lockFields = saving || submitting || !canEditFormRequirement('guardian_emergency');
    return (
      <div id="requirement-guardian_emergency" className={styles.grid2}>
      {renderFormRevisionFeedback('guardian_emergency')}
      <div className={styles.field}>
        <label>Guardian/Parent Name <span className={styles.requiredDiamond}>*</span></label>
        <input
          className={styles.input}
          value={student.guardian_name || ''}
          onChange={(e) => handleFieldChange('guardian_name', e.target.value)}
          placeholder="Full name"
          readOnly={lockFields}
        />
      </div>
      <div className={styles.field}>
        <label>Relationship <span className={styles.requiredDiamond}>*</span></label>
        <input
          className={styles.input}
          value={student.guardian_relationship || ''}
          onChange={(e) => handleFieldChange('guardian_relationship', e.target.value)}
          placeholder="e.g., Father"
          readOnly={lockFields}
        />
      </div>
      <div className={styles.field}>
        <label>Guardian Contact <span className={styles.requiredDiamond}>*</span></label>
        <input
          {...phoneFieldProps('guardian_contact')}
          readOnly={lockFields}
        />
        {phoneErrorText('guardian_contact')}
      </div>
      <div className={styles.field}>
        <label>Guardian Email <span className={styles.requiredDiamond}>*</span></label>
        <input
          className={styles.input}
          type="email"
          value={student.guardian_email || ''}
          onChange={(e) => handleFieldChange('guardian_email', e.target.value)}
          placeholder="guardian@example.com"
          readOnly={lockFields}
        />
      </div>
      <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
        <label>Guardian Address <span className={styles.requiredDiamond}>*</span></label>
        <input
          className={styles.input}
          value={student.guardian_address || ''}
          onChange={(e) => handleFieldChange('guardian_address', e.target.value)}
          placeholder="Street, Barangay, City"
          readOnly={lockFields}
        />
      </div>
      <div className={styles.field}>
        <label>Emergency Contact Person <span className={styles.requiredDiamond}>*</span></label>
        <input
          className={styles.input}
          value={student.emergency_contact || ''}
          onChange={(e) => handleFieldChange('emergency_contact', e.target.value)}
          placeholder="Full name"
          readOnly={lockFields}
        />
      </div>
      <div className={styles.field}>
        <label>Emergency Contact Number <span className={styles.requiredDiamond}>*</span></label>
        <input
          {...phoneFieldProps('emergency_contact_number')}
          readOnly={lockFields}
        />
        {phoneErrorText('emergency_contact_number')}
      </div>
      </div>
    );
  };

  const renderMedicalDocs = () => {
    const items = docsBySection('medical');
    if (items.length === 0) {
      return <p className={styles.empty}>No medical documents configured.</p>;
    }
    return <div>{(items).map(renderDocItem)}</div>;
  };

  /**
   * The Personal and Guardian tabs are forms, but a coordinator may also attach
   * file requirements to those sections, so their uploads render here too.
   */
  const renderSectionDocs = (section) => {
    const items = docsBySection(section);
    if (items.length === 0) return null;
    return (
      <div className={styles.docBlock}>
        <p className={styles.docBlockTitle}>Documents for this section</p>
        {items.map(renderDocItem)}
      </div>
    );
  };

  /**
   * Names the fields still missing from a form requirement so "fill this up
   * before submitting" says exactly what to fill in.
   */
  const renderFillUpNotice = (section) => {
    const rows = requirementStatuses
      .filter((status) => status.section === section && status.input_type === 'form')
      .map((status) => ({ ...status, missing: missingFieldsFor(status) }))
      .filter((status) => status.missing.length > 0);

    if (rows.length === 0) return null;
    return (
      <div className={styles.formNotice} role="status">
        <strong>Fill up before submitting</strong>
        <ul>
          {rows.map((item) => (
            <li key={item.code}>
              <strong>{item.name}</strong>: {item.missing.join(', ')}
            </li>
          ))}
        </ul>
      </div>
    );
  };

  const renderFormRevisionFeedback = (code) => {
    const feedback = revisionCodes.has(code) && requirementStatusByCode.get(code)?.requirement_feedback;
    return feedback && (
      <div className={styles.feedbackNotice} style={{ gridColumn: '1 / -1' }}>
        <strong>Teacher feedback</strong>
        <p>{feedback}</p>
      </div>
    );
  };

  const renderAcademicDocs = () => {
    const items = docsBySection('academic');
    if (items.length === 0) {
      return <p className={styles.empty}>No academic documents configured.</p>;
    }
    return <div>{(items).map(renderDocItem)}</div>;
  };

  if (!data) {
    return error ? (
      <div className={styles.page}>
        <p className={styles.error} role="alert">{error}</p>
        <button type="button" className={styles.btn} onClick={() => setLoadAttempt((attempt) => attempt + 1)}>
          Try again
        </button>
      </div>
    ) : <p className={styles.loading} role="status">Loading requirements...</p>;
  }

  const isSubmitted = Boolean(submission.submitted_at);

  const submissionStatus = String(submission?.status || '').trim().toLowerCase();
  const isApproved = submissionStatus === 'approved';
  const isOnHold = submissionStatus === 'hold';
  const isCoordinatorLocked = isApproved || isOnHold;
  const hasMissingUpload = requirementStatuses.some((item) => (
    item.input_type === 'file' && !item.completed && item.can_upload &&
    item.requirement_status !== 'NEEDS REVISION'
  ));

  const revisionCodes = new Set(
    revisionDocuments.map((doc) => String(doc.code || '').toLowerCase()).filter(Boolean)
  );
  const canEditFormRequirement = (code) => {
    const key = String(code || '').toLowerCase();
    const status = requirementStatusByCode.get(key)?.requirement_status;
    return !isCoordinatorLocked && (
      !isSubmitted || status === 'NEEDS REVISION' || revisionCodes.has(key)
    );
  };
  const hasEditableFormRevision = ['personal_information', 'guardian_emergency']
    .some((code) => canEditFormRequirement(code) && isSubmitted);

  if (checklistOnly) {
    const missions = requirementStatuses.map((item) => {
      const status = item.requirement_status;
      const code = String(item.code || '').toLowerCase();
      const approved = status === 'APPROVED';
      const needsRevision = !approved && (['NEEDS REVISION', 'REJECTED'].includes(status) || revisionCodes.has(code));
      const done = approved || (!needsRevision && item.completed);
      const canGo = !done && !isOnHold && (
        item.input_type === 'form' ? canEditFormRequirement(code) : item.can_upload
      );
      const waiting = done && !approved && (isSubmitted || status === 'RESUBMITTED - AWAITING REVIEW');
      const label = approved ? 'Approved' : done ? 'Completed' : needsRevision ? 'Needs Revision' : 'Missing';
      return { item, approved, done, canGo, waiting, label, needsRevision };
    }).sort((a, b) => Number(b.needsRevision) - Number(a.needsRevision) || Number(a.done) - Number(b.done));
    const approvedCount = missions.filter((mission) => mission.approved).length;
    const readyToSubmit = !isSubmitted && !isCoordinatorLocked && progress >= 100 &&
      missions.length > 0 && missions.every((mission) => mission.done);

    return (
      <div className={styles.page}>
        <header className={`${styles.pageHeader} ${styles.missionHeader}`}>
          <div className={styles.headerMain}>
            <h2>Pre-Immersion</h2>
            <p>Complete your requirement missions and submit them to your teacher for approval.</p>
          </div>
        </header>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {message && <p className={styles.message} role="status">{message}</p>}
        {data && (
          <>
            <section className={styles.section} aria-label="Requirements progress">
              <div className={styles.progressLabel}>
                <span><strong>Progress</strong> &mdash; {progress}% provided</span>
                <span>{completedRequirements}/{totalRequirements} requirements provided</span>
              </div>
              <div className={styles.progressBar}>
                <div className={styles.progressFill} style={{ width: `${progress}%`, background: progressColor }} />
              </div>
              {submission?.status && (
                <div className={styles.statusRow}>
                  <span className={styles.muted}>Submission status:</span>
                  <span className={`${styles.badge} ${statusBadgeClass(submission.status)}`}>
                    {statusLabel(submission.status)}
                  </span>
                  {submission?.reviewed_at && (
                    <span className={styles.muted}>
                      Reviewed on {formatDate(submission.reviewed_at)}
                      {submission.reviewed_by_name ? ` by ${submission.reviewed_by_name}` : ''}
                    </span>
                  )}
                  {!submission?.reviewed_at && submission?.submitted_at && (
                    <span className={styles.muted}>
                      Submitted on {formatDate(submission.submitted_at)}
                    </span>
                  )}
                </div>
              )}
            </section>
            <section className={styles.section} aria-labelledby="requirement-missions-title">
              <h2 id="requirement-missions-title">Requirement missions</h2>
              {missions.length === 0 ? <p>No requirements have been configured.</p> : (
                <>
                  <p>{approvedCount}/{missions.length} approved by your teacher</p>
                  <ul className={styles.missionChecklist}>
                    {missions.map(({ item, done, canGo, waiting, label, needsRevision }) => {
                      const Icon = needsRevision ? CircleAlert : done ? CheckCircle2 : Circle;
                      const flaggedFiles = needsRevision && item.input_type === 'file'
                        ? documents.filter((document) => document.code === item.code)
                        : [];
                      const flaggedNames = flaggedFiles.map((file) => file.original_name).filter(Boolean);
                      const feedback = needsRevision && (item.requirement_feedback || flaggedFiles[0]?.remarks);
                      const query = new URLSearchParams({
                        section: item.section || 'academic',
                        requirement: item.code,
                      });
                      return (
                        <li key={item.id} className={needsRevision ? styles.revisionMission : undefined}>
                          <Icon size={17} aria-hidden="true" />
                          <div className={styles.missionCopy}>
                            <strong>{item.name}</strong>
                            <span className={done ? styles.missionDone : styles.missionPending}>
                              {label}
                              {waiting && <span className={styles.missionWaiting}> · {isOnHold ? 'On hold' : 'Waiting for approval'}</span>}
                            </span>
                            {flaggedNames.length > 0 && (
                              <span className={styles.missionNote}>
                                {flaggedNames.length === 1 ? 'File to revise: ' : 'Files to revise: '}{flaggedNames.join(', ')}
                              </span>
                            )}
                            {feedback && <span className={styles.missionNote}>{feedback}</span>}
                          </div>
                          {canGo && (
                            <Link
                              className={styles.missionGo}
                              to={`/dashboard/student/pre-immersion/requirements?${query}`}
                              aria-label={`Go to ${item.name}`}
                            >
                              Go <ArrowRight size={15} aria-hidden="true" />
                            </Link>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
              {readyToSubmit && (
                <div className={styles.saveBar}>
                  <button type="button" className={styles.submitBtn} onClick={handleSubmit} disabled={submitting}>
                    {submitting ? 'Submitting...' : 'Submit Requirements'}
                  </button>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Lexend:wght@400;500;600;700;800&display=swap');
      `}</style>

      <div className={styles.pageHeader}>
        <div className={styles.headerMain}>
          <div>
            <h2>Requirements</h2>
            <p>Fill in your information and upload the required documents.</p>
          </div>
        </div>
      </div>

      {message && <div className={styles.message}>{message}</div>}
      {error && <div className={styles.error} role="alert">{error}</div>}
      {uploadRefresh === 'loading' && <p role="status" className={styles.muted}>Refreshing uploaded files…</p>}
      {uploadRefresh === 'failed' && (
        <div className={styles.error} role="alert">
          Could not refresh your uploaded files.
          <button type="button" className={styles.btn} onClick={refreshAfterUploads}>Try again</button>
        </div>
      )}

      {/* Only these requirements are unlocked for individual correction. */}
      {revisionDocuments.length > 0 && (
        <div className={styles.revisionNotice} role="status">
          <strong>Changes needed</strong>
          <p>
            Only the items below are editable. Correct each file or form and
            it will return to your teacher for review automatically.
          </p>
          <ul className={styles.revisionList}>
            {revisionDocuments.map((doc) => (
              <li key={doc.id}>
                {doc.name}
                {doc.section ? (
                  <span className={styles.revisionSection}>
                    {SECTION_META[doc.section]?.label || doc.section}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}

      {(submission?.coordinator_feedback || isOnHold || (isApproved && hasMissingUpload)) && (
        <div className={styles.section}>
          {submission?.coordinator_feedback && (
            <div className={styles.feedbackNotice}>
              <strong>Review feedback</strong>
              <p>{submission.coordinator_feedback}</p>
            </div>
          )}
          {isOnHold && (
            <div className={styles.holdNotice} role="status">
              <strong>Submission on hold</strong>
              <p>
                This approved submission is on hold. You cannot edit or resubmit it
                until your teacher releases the hold. Contact your teacher if you have questions.
              </p>
            </div>
          )}
          {isApproved && hasMissingUpload && (
            <p role="status">
              A required document is missing. Upload it from its section to send it to your teacher for review.
            </p>
          )}
        </div>
      )}

      <div className={styles.section}>
        <div className={styles.tabs}>
          {Object.entries(SECTION_META).map(([key, { label, shortLabel }]) => {
            // Every section carries a flag, not just the upload-based ones: the
            // Personal and Guardian forms have to be filled in before the
            // student can submit, so they need to show as missing too.
            const sectionDone = sections[`${key}Complete`];
            const missing = missingInSection(key);
            const indicator = sectionDone ? '✓' : missing > 0 ? `${missing} missing` : '';
            return (
              <button
                key={key}
                className={`${styles.tab} ${activeTab === key ? styles.active : ''}`}
                onClick={() => setActiveTab(key)}
              >
                <span className={styles.tabLabelFull}>{label}</span>
                <span className={styles.tabLabelShort}>{shortLabel}</span>
                {indicator && (
                  <span
                    className={`${styles.tabFlag} ${sectionDone ? styles.tabFlagDone : styles.tabFlagMissing}`}
                  >
                    {indicator}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {activeTab === 'personal' && (
          <>
            {renderFillUpNotice('personal')}
            {renderPersonalForm()}
            {renderSectionDocs('personal')}
          </>
        )}
        {activeTab === 'guardian' && (
          <>
            {renderFillUpNotice('guardian')}
            {renderGuardianForm()}
            {renderSectionDocs('guardian')}
          </>
        )}
        {activeTab === 'medical' && renderMedicalDocs()}
        {activeTab === 'academic' && renderAcademicDocs()}

        {!isCoordinatorLocked && (
          <div className={styles.saveBar}>
            {!isSubmitted ? (
              <div className={styles.saveBarActions}>
                <button
                  className={styles.submitBtn}
                  disabled={formBusy || documentBusy}
                  onClick={handleSubmit}
                >
                  {submitting ? 'Submitting...' : 'Submit Requirements'}
                </button>
                <button className={styles.btn} disabled={formBusy || documentBusy} onClick={handleSave}>
                  {saving ? 'Saving...' : 'Save Progress'}
                </button>
              </div>
            ) : hasEditableFormRevision ? (
              <div className={styles.saveBarActions}>
                <button className={styles.btn} disabled={formBusy || documentBusy} onClick={handleSave}>
                  {saving ? 'Saving...' : 'Save Corrected Form'}
                </button>
              </div>
            ) : null}
            {isSubmitted && (
              <p className={styles.muted}>
                You can upload missing files and correct items marked Needs Revision.
                Corrected files are resubmitted automatically; save corrected forms here.
              </p>
            )}
          </div>
        )}
      </div>

      {cameraItem && (
        <RequirementCamera
          requirement={cameraItem}
          onClose={() => setCameraItem(null)}
          onSelect={(file) => {
            selectFiles(cameraItem.code, [...(uploadFile[cameraItem.code] || []), file]);
            setCameraItem(null);
          }}
        />
      )}

      {uploadErrors.length > 0 && <UploadErrorDialog errors={uploadErrors} onDismiss={() => setUploadErrors([])} />}

      {/* Removal confirmation. A panel rather than a browser pop-up or a toast:
          it names the file and stays until the student answers. */}
      {confirmRemove && (
        <div className={styles.modalOverlay}>
          <div
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-labelledby="remove-document-title"
            aria-describedby="remove-document-text"
          >
            <h3 className={styles.modalTitle} id="remove-document-title">
              Remove this file?
            </h3>
            <p className={styles.modalText} id="remove-document-text">
              <strong>{confirmRemove.original_name || 'This file'}</strong> will be removed from your
              requirements. You can upload it again afterwards.
            </p>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.btn}
                onClick={() => setConfirmRemove(null)}
                disabled={deleting === confirmRemove.id}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.btnDanger}
                onClick={confirmRemoveFile}
                disabled={documentBusy || formBusy}
              >
                {deleting === confirmRemove.id ? 'Removing...' : 'Remove File'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Requirements;
