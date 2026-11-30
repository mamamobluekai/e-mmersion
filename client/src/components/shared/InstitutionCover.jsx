import { useState } from 'react';
import styles from './InstitutionCover.module.css';

export default function InstitutionCover({ url }) {
  const [failedUrl, setFailedUrl] = useState(null);
  if (!url || failedUrl === url) return null;
  return <img className={styles.cover} src={url} alt="" loading="lazy" onError={() => setFailedUrl(url)} />;
}
