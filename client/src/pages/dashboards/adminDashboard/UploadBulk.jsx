import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Upload,
  FileSpreadsheet,
  Download,
  X,
  CheckCircle2,
  AlertCircle,
  Users,
  ShieldCheck,
  FileText,
  Loader2,
  Trash2,
} from 'lucide-react';

import {
  uploadTeachersExcel,
  uploadCoordinatorsExcel,
  getUploadTemplateUrl,
} from '../../../api/adminApi';
import { useToast } from '../../../components/admin/toastContext';
import styles from './UploadUsers.module.css';

const UPLOAD_TYPES = [
  {
    key: 'teachers',
    title: 'Teachers',
    icon: Users,
    description:
      'Add teaching staff in bulk. Each row creates a teacher account with the department and designation you provide.',
    required: ['Employee ID', 'First Name', 'Last Name', 'Email', 'Department', 'Position'],
    optional: ['Phone Number'],
    upload: uploadTeachersExcel,
  },
  {
    key: 'coordinators',
    title: 'Coordinators',
    icon: ShieldCheck,
    description:
      'Add work immersion coordinators in bulk and email them temporary passwords.',
    required: [
      'Coordinator ID',
      'First Name',
      'Last Name',
      'Email',
      'Department',
      'Position',
    ],
    optional: ['Phone Number'],
    upload: uploadCoordinatorsExcel,
  },
];

const EMPTY_STATE = {
  file: null,
  loading: false,
  message: '',
  requestError: '',
  success: 0,
  failed: 0,
  errors: [],
  emailErrors: [],
};

function UploadCard({ config, state, onSelectFile, onClear, onUpload }) {
  const inputRef = useRef(null);
  const Icon = config.icon;

  const openPicker = () => inputRef.current?.click();

  return (
    <section className={styles.card}>
      <div className={styles.cardHeader}>
        <div className={styles.cardIcon}>
          <Icon size={18} />
        </div>

        <div className={styles.cardHeading}>
          <h3>{config.title}</h3>
          <p>{config.description}</p>
        </div>

        <button
          type="button"
          className={styles.templateBtn}
          onClick={() =>
            window.open(getUploadTemplateUrl(config.key), '_blank')
          }
          title={`Download the ${config.title.toLowerCase()} Excel template`}
        >
          <Download size={16} />
          Template
        </button>
      </div>

      <div className={styles.cardBody}>
        <div className={styles.columnsBlock}>
          <span className={styles.columnsLabel}>
            <FileSpreadsheet size={15} />
            Required columns
          </span>

          <div className={styles.chips}>
            {config.required.map((column) => (
              <span key={column} className={styles.chipRequired}>
                {column}
              </span>
            ))}

            {config.optional.map((column) => (
              <span key={column} className={styles.chipOptional}>
                {column}
              </span>
            ))}
          </div>
        </div>

        {state.file ? (
          <div className={styles.fileBox}>
            <div className={styles.fileInfo}>
              <FileText size={18} />

              <div>
                <strong>{state.file.name}</strong>
                <span>
                  {(state.file.size / 1024).toFixed(1)} KB • Excel workbook
                </span>
              </div>
            </div>

            <button
              type="button"
              className={styles.clearFileBtn}
              onClick={onClear}
              disabled={state.loading}
              aria-label="Remove selected file"
            >
              <X size={16} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={styles.dropzone}
            onClick={openPicker}
          >
            <Upload size={22} />
            <strong>Choose an Excel file</strong>
            <span>.xlsx or .xls • first sheet is read</span>
          </button>
        )}

        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,.xls"
          className={styles.hiddenInput}
          disabled={state.loading}
          onChange={(event) => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            input.value = '';
            if (file) onSelectFile(file);
          }}
        />

        <div className={styles.cardFooter}>
          <button
            type="button"
            className={styles.primaryBtn}
            onClick={onUpload}
            disabled={!state.file || state.loading}
          >
            {state.loading ? (
              <Loader2 size={16} className={styles.spin} />
            ) : (
              <Upload size={16} />
            )}
            {state.loading
              ? 'Uploading...'
              : `Upload ${config.title.toLowerCase()}`}
          </button>

          {state.message ? (
            <span className={styles.resultSummary}>
              {state.message}
            </span>
          ) : (
            <span className={styles.resultHint}>
              Each new user gets an email with a temporary password.
            </span>
          )}
        </div>

        {state.requestError && (
          <div className={styles.errorList} role="alert">
            <div className={styles.errorListHeader}>
              <AlertCircle size={15} />
              {state.requestError}
            </div>
          </div>
        )}

        {state.errors.length > 0 && (
          <div className={styles.errorList}>
            <div className={styles.errorListHeader}>
              <AlertCircle size={15} />
              {state.failed} row{state.failed === 1 ? '' : 's'} could not be
              imported
            </div>

            <ul>
              {state.errors.map((item, index) => (
                <li key={`${item.row}-${index}`}>
                  <span className={styles.errorRow}>Row {item.row}</span>
                  {item.error}
                </li>
              ))}
            </ul>
          </div>
        )}

        {state.emailErrors.length > 0 && (
          <div className={styles.errorList} role="alert">
            <div className={styles.errorListHeader}>Accounts created with email delivery issues</div>
            <ul>{state.emailErrors.map(({ row, email, error }) => <li key={email}>
              <span className={styles.errorRow}>Row {row}</span>{email} · {error}{' '}
              <Link to="/dashboard/admin/upload-users" state={{ resendEmail: email }}>Find account to resend email</Link>
            </li>)}</ul>
          </div>
        )}

        {state.success > 0 && state.errors.length === 0 && state.emailErrors.length === 0 && (
          <div className={styles.successNote}>
            <CheckCircle2 size={16} />
            {state.success} account{state.success === 1 ? '' : 's'} created
            successfully.
          </div>
        )}
      </div>
    </section>
  );
}

export default function UploadBulk() {
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [states, setStates] = useState(() =>
    Object.fromEntries(
      UPLOAD_TYPES.map((config) => [config.key, { ...EMPTY_STATE }]),
    ),
  );

  const handleSelectFile = (key, file) => {
    setStates((prev) => ({ ...prev, [key]: { ...EMPTY_STATE, file } }));
  };

  const handleUpload = async ({ key, upload }) => {
    const { file, loading } = states[key];
    if (!file || loading) return;

    setStates((prev) => ({
      ...prev,
      [key]: { ...EMPTY_STATE, file, loading: true },
    }));

    try {
      const { message = 'Upload complete.', results } = await upload(file);
      const { success, failed, errors, emailErrors = [] } = results;
      setStates((prev) => ({
        ...prev,
        [key]: { ...EMPTY_STATE, message, success, failed, errors, emailErrors },
      }));

      const type = success === 0 ? 'error' : failed > 0 || emailErrors.length > 0 ? 'warning' : 'success';
      showToast(message, type);
    } catch (err) {
      const requestError = err.message || 'Could not upload the workbook.';
      setStates((prev) => ({
        ...prev,
        [key]: { ...EMPTY_STATE, file, requestError },
      }));
      showToast(requestError, 'error');
    }
  };

  const handleClearResults = () => {
    setStates((prev) => Object.fromEntries(
      Object.entries(prev).map(([key, state]) => [
        key, state.loading ? state : { ...EMPTY_STATE, file: state.file },
      ]),
    ));
  };

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h1>Upload Users</h1>

          <p>
            Import teachers and coordinators in bulk from an Excel
            workbook. Download the template for each role to get the exact
            columns, a sample row, and a read-me sheet.
          </p>
        </div>
        <button
          type="button"
          className={styles.backBtn}
          onClick={() => navigate('/dashboard/admin/upload-users')}
          aria-label="Back to Upload Users"
        >
          <ArrowLeft size={16} strokeWidth={1.9} aria-hidden="true" />
          Back
        </button>
      </div>

      <div className={styles.guideCard}>
        <div className={styles.guideIcon}>
          <FileText size={20} />
        </div>

        <div>
          <h3>Before you upload</h3>

          <ul>
            <li>Use the provided template and replace its sample row with your own data.</li>
            <li>Only the first sheet of the workbook is read.</li>
            <li>Emails must be unique across the system. IDs must be unique within their role.</li>
            <li>Duplicate or invalid rows are skipped and reported below the card.</li>
          </ul>
        </div>
      </div>

      <div className={styles.cardList}>
        {UPLOAD_TYPES.map((config) => (
          <UploadCard
            key={config.key}
            config={config}
            state={states[config.key]}
            onSelectFile={(file) => handleSelectFile(config.key, file)}
            onClear={() => handleSelectFile(config.key, null)}
            onUpload={() => handleUpload(config)}
          />
        ))}
      </div>

      {UPLOAD_TYPES.some((config) => states[config.key].message || states[config.key].requestError) && (
        <button
          type="button"
          className={styles.clearResultsBtn}
          onClick={handleClearResults}
        >
          <Trash2 size={16} />
          Clear upload results
        </button>
      )}
    </div>
  );
}
