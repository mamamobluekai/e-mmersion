import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { capturePhotoFile, usePhotoCamera } from '../../hooks/usePhotoCamera';
import styles from './ProfileCameraDialog.module.css';

export default function ProfileCameraDialog({ onClose, onSelect }) {
  const dialogRef = useRef(null);
  const videoRef = useRef(null);
  const pickerRef = useRef(null);
  const active = useRef(false);
  const titleId = useId();
  const [ready, setReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [photo, setPhoto] = useState(null);
  const [captureError, setCaptureError] = useState('');
  const cameraError = usePhotoCamera(videoRef, { facingMode: 'user', enabled: !photo });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    active.current = true;
    dialog.showModal();
    return () => {
      active.current = false;
      dialog.close();
      opener?.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!photo) return undefined;
    return () => URL.revokeObjectURL(photo.url);
  }, [photo]);

  async function capture() {
    if (!ready || capturing) return;
    setCaptureError('');
    setCapturing(true);
    try {
      const file = await capturePhotoFile(videoRef.current, 'profile-photo.jpg', 1200);
      if (active.current) setPhoto({ file, url: URL.createObjectURL(file) });
    } catch (err) {
      if (active.current) setCaptureError(err.message);
    } finally {
      if (active.current) setCapturing(false);
    }
  }

  function retake() {
    setReady(false);
    setPhoto(null);
  }

  function select(file) {
    if (!file) return;
    onClose();
    onSelect(file);
  }

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id={titleId}>Take a profile photo</h2>
      {photo && <img className={styles.preview} src={photo.url} alt="Captured profile photo" />}
      {!photo && !ready && !cameraError && <p role="status">Waiting for camera access…</p>}
      {(cameraError || captureError) && <p role="alert">{cameraError || captureError}</p>}
      <video
        ref={videoRef}
        className={styles.preview}
        aria-label="Live camera preview"
        hidden={Boolean(photo || cameraError)}
        autoPlay
        muted
        playsInline
        onPlaying={() => setReady(true)}
      />
      <input
        ref={pickerRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => select(event.target.files?.[0])}
      />
      <div className={styles.actions}>
        <button type="button" onClick={onClose}>Cancel</button>
        {photo ? (
          <>
            <button type="button" onClick={retake}>Retake</button>
            <button type="button" className={styles.primary} onClick={() => select(photo.file)}>Use photo</button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => pickerRef.current.click()}>Choose photo</button>
            <button type="button" className={styles.primary} onClick={capture} disabled={!ready || capturing}>
              {capturing ? 'Capturing…' : 'Capture photo'}
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}
