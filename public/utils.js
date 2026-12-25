export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatDateInput(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatTimeInput(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatTime12(msOrHHMM) {
  let hours = 0;
  let minutes = 0;
  if (typeof msOrHHMM === 'number') {
    const d = new Date(msOrHHMM);
    hours = d.getHours();
    minutes = d.getMinutes();
  } else if (typeof msOrHHMM === 'string' && /^\d{2}:\d{2}$/.test(msOrHHMM)) {
    [hours, minutes] = msOrHHMM.split(':').map(Number);
  } else {
    return String(msOrHHMM || '');
  }
  const suffix = hours >= 12 ? 'PM' : 'AM';
  const h12 = hours % 12 || 12;
  return `${h12}:${pad2(minutes)} ${suffix}`;
}

export function formatDatePretty(msOrDateKey) {
  let d;
  if (typeof msOrDateKey === 'number') {
    d = new Date(msOrDateKey);
  } else if (typeof msOrDateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(msOrDateKey)) {
    const [y, m, day] = msOrDateKey.split('-').map(Number);
    d = new Date(y, m - 1, day);
  } else {
    return String(msOrDateKey || '');
  }
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export function formatDuration(ms) {
  const abs = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  const hrs = Math.floor(abs / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  const secs = abs % 60;
  if (hrs > 0) {
    return `${hrs}h ${pad2(mins)}m ${pad2(secs)}s`;
  }
  return `${pad2(mins)}:${pad2(secs)}`;
}

export function roundUpToNext5Min(ms) {
  const five = 5 * 60 * 1000;
  return Math.ceil(ms / five) * five;
}

export function showToast(message, type = 'info', duration = 3400) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity 0.25s ease';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 260);
  }, duration);
}

export async function copyText(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${label}: ${text}`, 'ok', 2200);
  } catch {
    showToast(`Copy: ${text}`, 'info', 2800);
  }
}

export function readLocalJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function writeLocalJson(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function statusLabel(status, isOverdue = false) {
  if (isOverdue) return 'Overdue';
  const map = {
    available: 'Available',
    occupied: 'In Use',
    reserved: 'Reserved',
    awaiting_scan: 'Scanning',
    overdue: 'Overdue',
    pending_scan: 'Scan Pending',
    prebooked: 'Pre-Booked',
    active: 'Active',
    returned: 'Returned',
    cancelled: 'Cancelled',
    expired: 'Expired'
  };
  return map[status] || status;
}
