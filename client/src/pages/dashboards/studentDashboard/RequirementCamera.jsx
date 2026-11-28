import { useEffect, useRef, useState } from 'react';
import { capturePhotoFile, usePhotoCamera } from '../../../hooks/usePhotoCamera';
import styles from './Requirements.module.css';

export default function RequirementCamera({ requirement, onSelect, onClose }) {
  const dialogRef = useRef(null);
  const videoRef = useRef(null);
  const pickerRef = useRef(null);
  const active = useRef(false);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [captureError, setCaptureError] = useState('');
  const cameraError = usePhotoCamera(videoRef, { facingMode: 'environment' });
  const error = cameraError || captureError;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog.open) dialog.showModal();
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function capture() {
    if (!ready || saving) return;
    setCaptureError('');
    setSaving(true);
    try {
      const file = await capturePhotoFile(videoRef.current, `${requirement.code}-photo-${Date.now()}.jpg`);
      if (active.current) onSelect(file);
    } catch (err) {
      if (active.current) setCaptureError(err.message);
    } finally {
      if (active.current) setSaving(false);
    }
  }

  function selectFromDevice(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) onSelect(file);
  }

  return (
    <dialog
      ref={dialogRef}
      className={`${styles.modalCard} ${styles.cameraDialog}`}
      aria-labelledby="requirement-camera-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h3 className={styles.modalTitle} id="requirement-camera-title">Take photo</h3>
      <p className={styles.modalText}>{requirement.name}</p>
      {!error && !ready && <p role="status" className={styles.modalText}>Waiting for camera access…</p>}
      {error && <p role="alert" className={styles.modalText}>{error}</p>}
      <video
        ref={videoRef}
        className={styles.cameraPreview}
        aria-label="Live camera preview"
        hidden={Boolean(cameraError)}
        autoPlay
        muted
        playsInline
        onPlaying={() => setReady(true)}
      />
      <input
        ref={pickerRef}
        type="file"
        accept=".png,.jpg,.jpeg,image/png,image/jpeg"
        capture="environment"
        hidden
        onChange={selectFromDevice}
      />
      <div className={styles.modalActions}>
        <button type="button" className={styles.btn} onClick={onClose}>Cancel</button>
        <button type="button" className={styles.btn} onClick={() => pickerRef.current.click()}>Open photo picker</button>
        <button type="button" className={styles.btnSuccess} onClick={capture} disabled={!ready || saving}>
          {saving ? 'Saving photo…' : 'Capture photo'}
        </button>
      </div>
    </dialog>
  );
}
