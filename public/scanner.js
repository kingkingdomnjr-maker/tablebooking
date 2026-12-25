import { escapeHtml } from './utils.js';

let activeStream = null;
let scanRafId = null;
let barcodeDetector = null;
let lastCode = '';
let lastScanAt = 0;
let isScanning = false;
let currentOptions = null;

function getElements() {
  return {
    dialog: document.getElementById('scanner-dialog'),
    title: document.getElementById('scanner-title'),
    subtitle: document.getElementById('scanner-subtitle'),
    video: document.getElementById('scanner-video'),
    canvas: document.getElementById('scanner-canvas'),
    status: document.getElementById('scanner-camera-status'),
    checklist: document.getElementById('scanner-checklist'),
    feedback: document.getElementById('scanner-feedback'),
    manualInput: document.getElementById('manual-qr-input'),
    manualBtn: document.getElementById('manual-qr-submit'),
    quickChips: document.getElementById('manual-qr-chips'),
    closeBtn: document.getElementById('scanner-close-btn')
  };
}

let listenersBound = false;

function bindScannerEvents() {
  if (listenersBound) return;
  listenersBound = true;
  const el = getElements();

  el.closeBtn.addEventListener('click', () => closeScanner());
  el.dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeScanner();
  });
  el.dialog.addEventListener('click', (e) => {
    if (e.target === el.dialog) closeScanner();
  });

  const submitManual = async () => {
    const val = el.manualInput.value.trim();
    if (!val) return;
    el.manualInput.value = '';
    await handleDetectedCode(val);
  };

  el.manualBtn.addEventListener('click', submitManual);
  el.manualInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitManual();
    }
  });
}

async function handleDetectedCode(rawCode) {
  if (!currentOptions || !rawCode) return;
  const now = Date.now();
  if (rawCode === lastCode && now - lastScanAt < 1800) {
    return; // debounce duplicate frame hits
  }
  lastCode = rawCode;
  lastScanAt = now;

  try {
    const result = await currentOptions.onScan(rawCode);
    if (result?.feedback) {
      setScannerFeedback(result.feedback, result.ok ? 'ok' : 'err');
    }
    if (result?.checklistHtml !== undefined) {
      updateScannerChecklist(result.checklistHtml);
    }
    if (result?.closeAfterMs) {
      setTimeout(() => closeScanner(), result.closeAfterMs);
    }
    if (result?.close) {
      closeScanner();
    }
  } catch (err) {
    setScannerFeedback(err?.message || 'Scan failed.', 'err');
  }
}

export function setScannerFeedback(text, kind = 'ok') {
  const el = getElements();
  if (!text) {
    el.feedback.classList.add('hidden');
    return;
  }
  el.feedback.textContent = text;
  el.feedback.className = `scanner-feedback ${kind}`;
}

export function updateScannerChecklist(html) {
  const el = getElements();
  if (!html) {
    el.checklist.classList.add('hidden');
    el.checklist.innerHTML = '';
    return;
  }
  el.checklist.innerHTML = html;
  el.checklist.classList.remove('hidden');
}

function stopCamera() {
  isScanning = false;
  if (scanRafId) {
    cancelAnimationFrame(scanRafId);
    scanRafId = null;
  }
  if (activeStream) {
    for (const track of activeStream.getTracks()) {
      track.stop();
    }
    activeStream = null;
  }
  const el = getElements();
  if (el.video) {
    el.video.srcObject = null;
  }
}

async function startCamera() {
  const el = getElements();
  el.status.textContent = 'Requesting camera access…';

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    el.status.textContent = 'Camera API unavailable — use manual code below';
    return;
  }

  try {
    activeStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 720 },
        height: { ideal: 720 }
      },
      audio: false
    });
    el.video.srcObject = activeStream;
    await el.video.play();

    if ('BarcodeDetector' in window) {
      try {
        barcodeDetector = new BarcodeDetector({ formats: ['qr_code'] });
      } catch {
        barcodeDetector = null;
      }
    }

    el.status.textContent = 'Point camera at Table/Chair QR code';
    isScanning = true;
    scanLoop();
  } catch (err) {
    const msg =
      err?.name === 'NotAllowedError'
        ? 'Camera permission denied — allow camera or enter ID below'
        : 'Camera not found — use manual QR code below';
    el.status.textContent = msg;
  }
}

async function scanLoop() {
  if (!isScanning) return;
  const el = getElements();
  const video = el.video;

  if (video.readyState >= 2) {
    let found = null;

    if (barcodeDetector) {
      try {
        const codes = await barcodeDetector.detect(video);
        if (codes.length > 0 && codes[0].rawValue) {
          found = codes[0].rawValue;
        }
      } catch {
        barcodeDetector = null;
      }
    }

    if (!found && typeof window.jsQR === 'function') {
      const w = video.videoWidth || 320;
      const h = video.videoHeight || 320;
      const scale = Math.min(1, 480 / Math.max(w, h));
      const cw = Math.max(1, Math.floor(w * scale));
      const ch = Math.max(1, Math.floor(h * scale));
      const canvas = el.canvas;
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(video, 0, 0, cw, ch);
      const imageData = ctx.getImageData(0, 0, cw, ch);
      const qr = window.jsQR(imageData.data, cw, ch, { inversionAttempts: 'dontInvert' });
      if (qr?.data) {
        found = qr.data;
      }
    }

    if (found) {
      await handleDetectedCode(found);
    }
  }

  if (isScanning) {
    scanRafId = requestAnimationFrame(() => {
      setTimeout(scanLoop, 140);
    });
  }
}

export function openScanner(options) {
  bindScannerEvents();
  currentOptions = options;
  lastCode = '';
  lastScanAt = 0;

  const el = getElements();
  el.title.textContent = options.title || 'Scan QR Code';
  el.subtitle.textContent = options.subtitle || 'Point camera at the table or chair QR sticker';
  setScannerFeedback('', 'ok');
  updateScannerChecklist(options.checklistHtml || '');

  const chips = options.quickChips || ['T1', 'T2', 'T3', 'C1', 'C2', 'C3', 'C4', 'C5', 'C6'];
  el.quickChips.innerHTML = chips
    .map(
      (id) => `<button type="button" class="quick-chip" data-chip="${escapeHtml(id)}">${escapeHtml(id)}</button>`
    )
    .join('');
  el.quickChips.querySelectorAll('[data-chip]').forEach((btn) => {
    btn.addEventListener('click', () => handleDetectedCode(btn.dataset.chip));
  });

  if (!el.dialog.open) {
    el.dialog.showModal();
  }
  startCamera();
}

export function closeScanner() {
  stopCamera();
  const el = getElements();
  if (el.dialog.open) {
    el.dialog.close();
  }
  currentOptions = null;
}
