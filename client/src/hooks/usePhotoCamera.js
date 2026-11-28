import { useEffect, useState } from 'react';

function cameraError(error) {
  if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
    return 'Camera access is blocked. Allow camera access in your browser, or choose a photo from your device.';
  }
  if (error.name === 'NotFoundError') return 'No camera was found. Choose a photo from your device.';
  return 'The camera could not start. Close any other app using it, or choose a photo from your device.';
}

export function usePhotoCamera(videoRef, { facingMode, enabled = true }) {
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled) return undefined;
    const video = videoRef.current;
    let cancelled = false;
    let stream;

    async function startCamera() {
      if (cancelled) return;
      setError('');
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setError('Camera preview needs HTTPS or localhost in a supported browser. You can still choose a photo from your device.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: facingMode }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
        } else {
          video.srcObject = stream;
        }
      } catch (err) {
        if (!cancelled) setError(cameraError(err));
      }
    }

    queueMicrotask(startCamera);
    return () => {
      cancelled = true;
      if (video.srcObject === stream) video.srcObject = null;
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [enabled, facingMode, videoRef]);

  return error;
}

export function capturePhotoFile(video, filename, maxDimension = Infinity) {
  const { videoWidth: width, videoHeight: height } = video;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!width || !height || !context) {
    return Promise.reject(new Error('The photo could not be captured. Try again or choose a photo from your device.'));
  }
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  return new Promise((resolve, reject) => {
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(new File([blob], filename, { type: 'image/jpeg' }));
      } else {
        reject(new Error('The photo could not be saved. Try again or choose a photo from your device.'));
      }
    }, 'image/jpeg', 0.9);
  });
}
