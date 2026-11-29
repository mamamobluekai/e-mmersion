import { useRef, useState } from 'react';
import { Download } from 'lucide-react';
import ConfirmModal from './admin/ConfirmModal';
import styles from './CoordinatorExportButton.module.css';

export default function CoordinatorExportButton({ onExport, disabled, message = 'Choose a file format to download the current results.' }) {
  const dialog = useRef(null);
  const exportButton = useRef(null);
  const [format, setFormat] = useState('xlsx');
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  function closeConfirmation() {
    dialog.current?.close();
    exportButton.current?.focus({ preventScroll: true });
  }

  async function download() {
    setExporting(true);
    setError('');
    try {
      await onExport(format);
    } catch (err) {
      setError(err.message || 'Could not export this report.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className={styles.export}>
      <button ref={exportButton} type="button" className={styles.button} disabled={disabled} aria-haspopup="dialog" onClick={() => {
        setError('');
        setFormat('xlsx');
        dialog.current.showModal();
      }}>
        <Download size={17} aria-hidden="true" />
        Export Report
      </button>
      {error && <span className={styles.error} role="alert">{error}</span>}
      <dialog
        ref={dialog}
        className={styles.confirmDialog}
        aria-label="Export report"
        onCancel={(event) => {
          event.preventDefault();
          if (!exporting) closeConfirmation();
        }}
      >
        <ConfirmModal
          isOpen
          inNativeDialog
          title="Export report?"
          message={message}
          confirmLabel="Yes, Export"
          cancelLabel="No"
          loadingLabel="Exporting…"
          onConfirm={download}
          onClose={closeConfirmation}
        >
          <label className={styles.format}>
            File format
            <select value={format} onChange={(event) => setFormat(event.target.value)} disabled={exporting}>
              <option value="xlsx">Excel (.xlsx)</option>
              <option value="csv">CSV (.csv)</option>
            </select>
          </label>
        </ConfirmModal>
      </dialog>
    </div>
  );
}
