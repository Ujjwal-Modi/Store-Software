'use client';

import { useEffect, useState } from 'react';

// Live camera barcode scanning. Works on phones and laptops over HTTPS
// (Vercel gives you HTTPS automatically) or on http://localhost.
export default function CameraScanner({ onResult, onClose }) {
  const [msg, setMsg] = useState('Starting camera…');

  useEffect(() => {
    let scanner = null;
    let done = false;
    let cancelled = false;

    (async () => {
      const { Html5Qrcode, Html5QrcodeSupportedFormats: F } = await import('html5-qrcode');
      if (cancelled) return;
      scanner = new Html5Qrcode('cam-reader', {
        verbose: false,
        formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.ITF, F.QR_CODE],
      });
      await scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: (w, h) => ({ width: Math.min(320, w * 0.85), height: Math.min(160, h * 0.5) }) },
        (text) => {
          if (done) return;
          done = true;
          if (navigator.vibrate) navigator.vibrate(80);
          scanner.stop().catch(() => {}).finally(() => onResult(text.trim()));
        },
        () => {}
      );
      if (cancelled) { scanner.stop().catch(() => {}); return; }
      setMsg('Point the camera at the barcode');
    })().catch(() => setMsg('Could not open the camera. Allow camera access in the browser, or type the barcode.'));

    return () => {
      cancelled = true;
      if (scanner && scanner.isScanning) scanner.stop().catch(() => {});
    };
  }, [onResult]);

  return (
    <div className="camera">
      <div id="cam-reader" />
      <div className="row">
        <span>{msg}</span>
        <button type="button" className="sm" onClick={onClose}>Close camera</button>
      </div>
    </div>
  );
}
