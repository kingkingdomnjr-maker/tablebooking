let audioCtx = null;
let alarmInterval = null;
let isPlaying = false;
let snoozeUntilMs = 0;
let notifiedOverdueIds = new Set();
let warned5MinIds = new Set();

function ensureAudioContext() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function unlockAudio() {
  const ctx = ensureAudioContext();
  if (!ctx) return false;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.04);
    return true;
  } catch {
    return false;
  }
}

function playBeepSequence(urgent = true) {
  const ctx = ensureAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const freqs = urgent ? [880, 1175, 880, 1175] : [660, 880];
  freqs.forEach((freq, idx) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = urgent ? 'sawtooth' : 'sine';
    osc.frequency.setValueAtTime(freq, now + idx * 0.16);
    gain.gain.setValueAtTime(0.0001, now + idx * 0.16);
    gain.gain.exponentialRampToValueAtTime(urgent ? 0.22 : 0.1, now + idx * 0.16 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.16 + 0.13);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + idx * 0.16);
    osc.stop(now + idx * 0.16 + 0.14);
  });
}

export function testAlarmSound() {
  unlockAudio();
  playBeepSequence(true);
  if (navigator.vibrate) {
    navigator.vibrate([250, 100, 250]);
  }
}

export function requestNotificationPermission() {
  if (!('Notification' in window)) return Promise.resolve('unsupported');
  if (Notification.permission === 'granted') return Promise.resolve('granted');
  return Notification.requestPermission().catch(() => 'denied');
}

function sendBrowserNotification(title, body, tag) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    new Notification(title, {
      body,
      tag,
      requireInteraction: true
    });
  } catch {
    // ignore mobile browsers requiring service worker
  }
}

export function startOverdueAlarm() {
  if (isPlaying) return;
  if (Date.now() < snoozeUntilMs) return;
  isPlaying = true;
  playBeepSequence(true);
  if (navigator.vibrate) {
    navigator.vibrate([400, 200, 400]);
  }
  alarmInterval = setInterval(() => {
    if (Date.now() < snoozeUntilMs) {
      stopOverdueAlarm();
      return;
    }
    playBeepSequence(true);
    if (navigator.vibrate) {
      navigator.vibrate([400, 200, 400]);
    }
  }, 2200);
}

export function stopOverdueAlarm() {
  isPlaying = false;
  if (alarmInterval) {
    clearInterval(alarmInterval);
    alarmInterval = null;
  }
}

export function snoozeAlarm(minutes = 2) {
  snoozeUntilMs = Date.now() + minutes * 60 * 1000;
  stopOverdueAlarm();
}

export function clearSnooze() {
  snoozeUntilMs = 0;
}

export function isSnoozed() {
  return Date.now() < snoozeUntilMs;
}

export function checkBookingAlarmState(booking, nowMs) {
  if (!booking || booking.status !== 'active') {
    stopOverdueAlarm();
    return { overdue: false, warning: false };
  }

  const unreturned = booking.items.filter((it) => !it.returnedAtMs);
  if (unreturned.length === 0) {
    stopOverdueAlarm();
    return { overdue: false, warning: false };
  }

  const remainingMs = booking.endMs - nowMs;

  if (remainingMs <= 0) {
    if (!notifiedOverdueIds.has(booking.id)) {
      notifiedOverdueIds.add(booking.id);
      sendBrowserNotification(
        'StudySeat: Return Time Over!',
        `Please return ${unreturned.map((i) => i.id).join(', ')} to Security immediately.`,
        `overdue-${booking.id}`
      );
    }
    startOverdueAlarm();
    return { overdue: true, warning: false, overdueMs: Math.abs(remainingMs), unreturned };
  }

  stopOverdueAlarm();

  if (remainingMs <= 5 * 60 * 1000 && !warned5MinIds.has(booking.id)) {
    warned5MinIds.add(booking.id);
    playBeepSequence(false);
    sendBrowserNotification(
      'StudySeat: 5 Minutes Remaining',
      `Your return time for ${unreturned.map((i) => i.id).join(', ')} is in 5 minutes.`,
      `warn-${booking.id}`
    );
    return { overdue: false, warning: true, remainingMs, unreturned };
  }

  return { overdue: false, warning: remainingMs <= 5 * 60 * 1000, remainingMs, unreturned };
}
