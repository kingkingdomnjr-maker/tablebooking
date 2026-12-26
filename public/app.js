import {
  escapeHtml,
  formatDuration,
  formatTime12,
  readLocalJson,
  writeLocalJson,
  showToast
} from './utils.js';
import {
  checkBookingAlarmState,
  snoozeAlarm,
  isSnoozed,
  stopOverdueAlarm
} from './alarm.js';
import { renderBookView, renderPassView, renderScanView } from './student.js';
import { renderAdminView } from './admin.js';

const STORAGE_MY_BOOKING = 'studyseat_my_booking';
const STORAGE_ADMIN = 'studyseat_admin_session';

const state = {
  tab: 'book',
  config: null,
  serverTimeDiffMs: 0, // effectiveServerNow - Date.now()
  myBooking: null,
  myBookingKey: null,
  adminToken: null,
  adminUsername: null,
  adminOverdueCount: 0
};

function loadPersistedSessions() {
  const savedBk = readLocalJson(STORAGE_MY_BOOKING, null);
  if (savedBk?.id && savedBk?.accessKey) {
    state.myBooking = { id: savedBk.id, status: 'loading', items: [] };
    state.myBookingKey = savedBk.accessKey;
  }
  const savedAdm = readLocalJson(STORAGE_ADMIN, null);
  if (savedAdm?.token) {
    state.adminToken = savedAdm.token;
    state.adminUsername = savedAdm.username || 'security';
  }
}

async function api(url, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function getEffectiveNowMs() {
  return Date.now() + state.serverTimeDiffMs;
}

function syncServerClock(serverNowMs) {
  if (Number.isFinite(serverNowMs)) {
    state.serverTimeDiffMs = serverNowMs - Date.now();
  }
}

function updateTopStatus() {
  const pill = document.getElementById('clock-status-pill');
  const banner = document.getElementById('global-banner');
  const cfg = state.config;
  if (!cfg || !pill || !banner) return;

  const now = new Date(getEffectiveNowMs());
  const timeStr = formatTime12(now.getTime());
  pill.textContent = `${cfg.isOpenNow ? 'OPEN' : 'CLOSED'} · ${timeStr}`;
  pill.className = `status-pill ${cfg.isOpenNow ? 'status-open' : 'status-closed'}`;

  if (cfg.isDemoClock) {
    banner.className = 'global-banner banner-demo no-print';
    banner.innerHTML = `<span>Demo Clock Active: <strong>${escapeHtml(timeStr)}</strong> (${cfg.isOpenNow ? 'Open' : 'Closed'})</span>`;
    banner.classList.remove('hidden');
  } else if (!cfg.isOpenNow) {
    banner.className = 'global-banner banner-closed no-print';
    banner.innerHTML = `<span>Closed from 7:45 PM to 7:00 AM. You can still pre-book for tomorrow!</span>`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

function updateActivePassBar() {
  const bar = document.getElementById('active-pass-bar');
  const dot = document.getElementById('nav-pass-dot');
  const b = state.myBooking;

  if (!b || !b.code || b.status === 'returned' || b.status === 'cancelled' || b.status === 'expired') {
    bar.classList.add('hidden');
    dot.classList.add('hidden');
    return;
  }

  dot.classList.remove('hidden');
  dot.classList.toggle('overdue', Boolean(b.isOverdue));

  if (state.tab === 'pass') {
    bar.classList.add('hidden');
    return;
  }

  const nowMs = getEffectiveNowMs();
  let msg = '';
  if (b.status === 'active') {
    const rem = b.endMs - nowMs;
    msg = rem <= 0
      ? `OVERDUE ${formatDuration(rem)} — Return ${b.unreturnedIds.join(', ')}!`
      : `${b.items.map((i) => i.id).join(', ')} · Return in ${formatDuration(rem)}`;
  } else if (b.status === 'pending_scan') {
    msg = `Scan QR for ${b.items.map((i) => i.id).join(', ')} to activate`;
  } else if (b.status === 'prebooked') {
    msg = b.canCheckIn
      ? `Pre-booking ${b.code} ready to check in!`
      : `Pre-booked ${b.code} · ${formatTime12(b.startTime)}`;
  }

  bar.className = `active-pass-bar no-print ${b.isOverdue ? 'is-overdue' : ''}`;
  bar.innerHTML = `
    <span class="small" style="font-weight:700;">${escapeHtml(msg)}</span>
    <button type="button" id="mini-open-pass">View Pass</button>
  `;
  bar.classList.remove('hidden');
  bar.querySelector('#mini-open-pass')?.addEventListener('click', () => navigate('pass'));
}

function updateNavActive() {
  const shell = document.getElementById('app-shell');
  shell.classList.toggle('wide-admin', state.tab === 'admin');
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === state.tab);
  });
  const badge = document.getElementById('nav-overdue-badge');
  if (state.adminOverdueCount > 0) {
    badge.textContent = String(state.adminOverdueCount);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

function getContext() {
  return {
    api,
    get config() { return state.config; },
    get myBooking() { return state.myBooking && state.myBooking.code ? state.myBooking : null; },
    get myBookingKey() { return state.myBookingKey; },
    get adminToken() { return state.adminToken; },
    get adminUsername() { return state.adminUsername; },
    getEffectiveNowMs,
    refreshConfig,
    navigate,
    saveMyBooking(booking, accessKey) {
      state.myBooking = booking;
      state.myBookingKey = accessKey;
      writeLocalJson(STORAGE_MY_BOOKING, { id: booking.id, accessKey });
      updateActivePassBar();
    },
    clearMyBooking() {
      state.myBooking = null;
      state.myBookingKey = null;
      writeLocalJson(STORAGE_MY_BOOKING, null);
      stopOverdueAlarm();
      updateActivePassBar();
      const dlg = document.getElementById('alarm-dialog');
      if (dlg?.open) dlg.close();
    },
    setAdminSession(token, username) {
      state.adminToken = token;
      state.adminUsername = username;
      writeLocalJson(STORAGE_ADMIN, { token, username });
    },
    clearAdminSession() {
      state.adminToken = null;
      state.adminUsername = null;
      state.adminOverdueCount = 0;
      writeLocalJson(STORAGE_ADMIN, null);
      updateNavActive();
    },
    setAdminOverdueCount(count) {
      state.adminOverdueCount = count;
      updateNavActive();
    }
  };
}

async function refreshConfig() {
  const cfg = await api('/api/config');
  state.config = cfg;
  syncServerClock(cfg.serverNowMs);
  updateTopStatus();
}

async function refreshMyBooking() {
  if (!state.myBooking?.id || !state.myBookingKey) return;
  try {
    const res = await api(`/api/bookings/${state.myBooking.id}`, {
      headers: { 'x-booking-key': state.myBookingKey }
    });
    syncServerClock(res.serverNowMs);
    state.myBooking = res.booking;
    updateActivePassBar();
  } catch (err) {
    if (err.status === 404) {
      getContext().clearMyBooking();
    }
  }
}

async function renderCurrentTab() {
  const main = document.getElementById('main-content');
  updateNavActive();
  updateTopStatus();
  updateActivePassBar();

  const ctx = getContext();
  if (!state.config) {
    await refreshConfig();
  }

  if (state.tab === 'book') {
    await renderBookView(main, ctx);
  } else if (state.tab === 'pass') {
    renderPassView(main, ctx);
  } else if (state.tab === 'scan') {
    renderScanView(main, ctx);
  } else if (state.tab === 'admin') {
    await renderAdminView(main, ctx);
  }
}

function navigate(tab) {
  const valid = ['book', 'pass', 'scan', 'admin'];
  const next = valid.includes(tab) ? tab : 'book';
  state.tab = next;
  if (location.hash !== `#${next}`) {
    history.replaceState(null, '', `#${next}`);
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
  renderCurrentTab();
}

function connectEvents() {
  try {
    const es = new EventSource('/api/events');
    es.onmessage = async (event) => {
      try {
        const data = JSON.parse(event.data);
        syncServerClock(data.serverNowMs);
        await refreshConfig();
        await refreshMyBooking();
        if (state.tab === 'book' || state.tab === 'scan') {
          if (data.reason !== 'connected') renderCurrentTab();
        } else if (state.tab === 'pass' && data.reason !== 'connected') {
          renderCurrentTab();
        } else if (state.tab === 'admin' && state.adminToken && data.reason !== 'connected') {
          renderCurrentTab();
        }
      } catch {
        // ignore malformed event
      }
    };
  } catch {
    // fallback polling handles updates
  }
}

function setupAlarmDialog() {
  const dlg = document.getElementById('alarm-dialog');
  document.getElementById('alarm-mute-btn').addEventListener('click', () => {
    snoozeAlarm(2);
    dlg.close();
    showToast('Alarm silenced for 2 minutes. Please return your table/chairs!', 'warn', 3500);
  });
  document.getElementById('alarm-view-pass-btn').addEventListener('click', () => {
    dlg.close();
    navigate('pass');
  });
}

function tickLoop() {
  const nowMs = getEffectiveNowMs();
  updateTopStatus();

  const b = state.myBooking;
  if (b && b.code) {
    // Refresh countdown on pass view
    const cd = document.getElementById('pass-countdown');
    if (cd) {
      if (b.status === 'active') {
        cd.textContent = formatDuration(b.endMs - nowMs);
      } else if (b.status === 'pending_scan') {
        cd.textContent = formatDuration(Math.max(0, (b.expiresAtMs || nowMs) - nowMs));
      } else if (b.status === 'prebooked') {
        cd.textContent = b.canCheckIn ? 'Scan QR' : formatDuration(Math.max(0, b.startMs - nowMs));
      }
    }

    // Evaluate overdue alarm for student holding unreturned furniture
    const alarmState = checkBookingAlarmState(b, nowMs);
    const dlg = document.getElementById('alarm-dialog');
    if (alarmState.overdue) {
      b.isOverdue = true;
      document.getElementById('alarm-items').innerHTML = alarmState.unreturned
        .map((it) => `<span>${escapeHtml(it.label)} (${escapeHtml(it.id)})</span>`)
        .join('');
      document.getElementById('alarm-overdue-clock').textContent = `${formatDuration(alarmState.overdueMs)} overdue`;
      if (!dlg.open && !isSnoozed()) {
        dlg.showModal();
      }
    } else {
      if (dlg.open) dlg.close();
      if (alarmState.warning) {
        showToast('5 minutes left! Please prepare to return your tables & chairs.', 'warn', 5000);
      }
    }
  }

  updateActivePassBar();
}

async function init() {
  loadPersistedSessions();
  setupAlarmDialog();

  document.getElementById('brand-home').addEventListener('click', () => navigate('book'));
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.tab));
  });

  window.addEventListener('hashchange', () => {
    const h = location.hash.replace('#', '');
    if (['book', 'pass', 'scan', 'admin'].includes(h) && h !== state.tab) {
      state.tab = h;
      renderCurrentTab();
    }
  });

  const initialHash = location.hash.replace('#', '');
  if (['book', 'pass', 'scan', 'admin'].includes(initialHash)) {
    state.tab = initialHash;
  }

  try {
    await refreshConfig();
    await refreshMyBooking();
    await renderCurrentTab();
    connectEvents();
    setInterval(tickLoop, 1000);
    setInterval(() => {
      refreshConfig().catch((err) => {
        console.error('Failed to refresh booking status:', err);
      });
    }, 30000);
    setInterval(refreshMyBooking, 15000);
  } catch (err) {
    document.getElementById('main-content').innerHTML = `
      <section class="card">
        <div class="notice notice-danger">Failed to connect to StudySeat server: ${escapeHtml(err.message)}</div>
      </section>
    `;
  }
}

init();
