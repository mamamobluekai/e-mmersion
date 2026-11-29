import { useEffect, useState } from 'react';
import { getFileBlob } from '../api/fileApi';

export function useFilePreview(fileId) {
  const [preview, setPreview] = useState(null);

  useEffect(() => {
    if (!fileId) return;
    const controller = new AbortController();
    let previewUrl;
    getFileBlob(fileId, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      previewUrl = URL.createObjectURL(blob);
      setPreview({ fileId, url: previewUrl });
    }).catch((failure) => {
      if (!controller.signal.aborted) setPreview({ fileId, error: failure.message });
    });
    return () => {
      controller.abort();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [fileId]);

  return preview?.fileId === fileId ? preview : {};
}
