import { useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { uploadInstitutionCover } from '../../../api/supervisorApi';
import InstitutionCover from '../../../components/shared/InstitutionCover';
import styles from './SupervisorPartnerInstitutions.module.css';

export default function InstitutionCoverEditor({ institution }) {
  const [url, setUrl] = useState(institution.cover_photo_url);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const picker = useRef(null);

  async function chooseCover(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || busy) return;
    if (file.size > 5 * 1024 * 1024) {
      setFeedback({ error: true, message: 'Choose a cover photo up to 5 MB.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const { institution: saved } = await uploadInstitutionCover(institution.id, file);
      setUrl(saved.cover_photo_url);
      setFeedback({ message: 'Cover photo saved.' });
    } catch (error) {
      setFeedback({ error: true, message: error.message });
    } finally {
      setBusy(false);
    }
  }

  return <div className={styles.coverEditor}>
    <InstitutionCover url={url} />
    <input type="file" ref={picker} hidden accept=".jpg,.jpeg,.png,.gif,.webp" onChange={chooseCover} />
    <div className={styles.coverActions}>
      <button type="button" className={styles.secondary} disabled={busy} onClick={() => picker.current.click()}>
        <ImagePlus size={16} aria-hidden="true" />
        {busy ? 'Uploading…' : url ? 'Replace cover photo' : 'Upload cover photo'}
      </button>
      <small>JPG, PNG, GIF or WebP · Up to 5 MB</small>
    </div>
    {feedback && <p className={styles.coverFeedback} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
  </div>;
}
