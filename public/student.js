import {
  escapeHtml,
  formatDateInput,
  formatTimeInput,
  formatTime12,
  formatDatePretty,
  formatDuration,
  roundUpToNext5Min,
  showToast,
  copyText,
  statusLabel
} from './utils.js';
import { openScanner } from './scanner.js';
import {
  unlockAudio,
  testAlarmSound,
  requestNotificationPermission,
  snoozeAlarm
} from './alarm.js';

const draft = {
  mode: 'ontime',
  tableCount: 1,
  chairCount: 2,
  date: '',
  startTime: '',
  endTime: '',
  studentId: '',
  name: '',
  phone: '',
  department: 'B.Tech IT',
  year: '1st Year',
  transactionId: '',
  initializedForMode: null,
  lastAvailability: null
};

let lastScanIdentifyResult = null;
let lookupResults = null;

export function setBookingMode(mode) {
  if (mode !== 'ontime' && mode !== 'prebook') return false;
  if (draft.mode !== mode) {
    draft.mode = mode;
    draft.initializedForMode = null;
    draft.lastAvailability = null;
  }
  return true;
}

function buildDefaultTimes(mode, nowMs) {
  const now = new Date(nowMs);
  if (mode === 'ontime') {
    const startMs = nowMs;
    const closeToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 19, 45, 0, 0).getTime();
    let endMs = Math.min(roundUpToNext5Min(nowMs + 2 * 60 * 60 * 1000), closeToday);
    if (endMs <= startMs + 15 * 60 * 1000) {
      endMs = closeToday;
    }
    return {
      date: formatDateInput(startMs),
      startTime: formatTimeInput(startMs),
      endTime: formatTimeInput(endMs)
    };
  }

  // Pre-booking: default to +3 hours if within 07:00-19:45, else tomorrow 10:00 AM
  const candidate = new Date(roundUpToNext5Min(nowMs + 3 * 60 * 60 * 1000));
  const candMins = candidate.getHours() * 60 + candidate.getMinutes();
  if (candMins >= 7 * 60 && candMins <= 17 * 60 + 30) {
    const endMs = Math.min(
      candidate.getTime() + 2 * 60 * 60 * 1000,
      new Date(candidate.getFullYear(), candidate.getMonth(), candidate.getDate(), 19, 45, 0, 0).getTime()
    );
    return {
      date: formatDateInput(candidate.getTime()),
      startTime: formatTimeInput(candidate.getTime()),
      endTime: formatTimeInput(endMs)
    };
  }

  // If early morning (before 5:00 AM), today 7:00 AM is within 2-7 hours
  if (now.getHours() < 5) {
    const todayMorning = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 7, 0, 0, 0);
    const todayEnd = new Date(todayMorning.getTime() + 2 * 60 * 60 * 1000);
    return {
      date: formatDateInput(todayMorning.getTime()),
      startTime: formatTimeInput(todayMorning.getTime()),
      endTime: formatTimeInput(todayEnd.getTime())
    };
  }

  // Next day morning slot (within 24h)
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 10, 0, 0, 0);
  const maxAllowed = nowMs + 24 * 60 * 60 * 1000;
  let startMs = tomorrow.getTime();
  if (startMs > maxAllowed) {
    startMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 7, 0, 0, 0).getTime();
  }
  const endDt = new Date(startMs + 2 * 60 * 60 * 1000);
  const closeDt = new Date(new Date(startMs).getFullYear(), new Date(startMs).getMonth(), new Date(startMs).getDate(), 19, 45, 0, 0);
  return {
    date: formatDateInput(startMs),
    startTime: formatTimeInput(startMs),
    endTime: formatTimeInput(Math.min(endDt.getTime(), closeDt.getTime()))
  };
}

function renderChecklistChips(booking) {
  return booking.items
    .map((it) => {
      const cls = it.returnedAtMs ? 'returned' : it.scannedAtMs ? 'scanned' : it.type;
      const mark = it.returnedAtMs ? '↩ Returned' : it.scannedAtMs ? '✓ Scanned' : 'Pending';
      return `<span class="item-pill ${cls}">${escapeHtml(it.id)} · ${mark}</span>`;
    })
    .join('');
}

export function openCheckoutScanner(booking, accessKey, ctx) {
  const remaining = booking.items.filter((i) => !i.scannedAtMs).map((i) => i.id);
  openScanner({
    title: booking.mode === 'prebook' ? 'Pre-Booking QR Check-In' : 'Scan Allocated Furniture QR',
    subtitle: `Booking ${booking.code}: scan ${remaining.join(', ') || 'your items'}`,
    checklistHtml: renderChecklistChips(booking),
    quickChips: booking.items.map((i) => i.id),
    onScan: async (rawCode) => {
      const res = await ctx.api(`/api/bookings/${booking.id}/scan-checkout`, {
        method: 'POST',
        headers: { 'x-booking-key': accessKey },
        body: JSON.stringify({ qrCode: rawCode })
      });
      const updated = res.booking;
      ctx.saveMyBooking(updated, accessKey);
      if (res.allScanned) {
        unlockAudio();
        showToast(res.message, 'ok', 4200);
        ctx.navigate('pass');
        return {
          ok: true,
          feedback: res.message,
          checklistHtml: renderChecklistChips(updated),
          closeAfterMs: 1100
        };
      }
      return {
        ok: true,
        feedback: res.message,
        checklistHtml: renderChecklistChips(updated)
      };
    }
  });
}

function renderInventoryMini(inventory) {
  const tables = inventory.filter((i) => i.type === 'table');
  const chairs = inventory.filter((i) => i.type === 'chair');
  const availTables = tables.filter((i) => i.status === 'available').length;
  const availChairs = chairs.filter((i) => i.status === 'available').length;

  return `
    <div class="inv-summary">
      <div class="stat-tile">
        <span class="stat-label">Tables Free Right Now</span>
        <div class="stat-num">${availTables} <span>/ ${tables.length}</span></div>
      </div>
      <div class="stat-tile">
        <span class="stat-label">Chairs Free Right Now</span>
        <div class="stat-num">${availChairs} <span>/ ${chairs.length}</span></div>
      </div>
    </div>
    <p class="section-label">Individual QR Units</p>
    <div class="inv-grid">
      ${inventory
        .map(
          (item) => `
        <div class="inv-chip is-${escapeHtml(item.status)} type-${escapeHtml(item.type)}">
          <span class="furniture-silhouette" aria-hidden="true">
            ${
              item.type === 'table'
                ? '<svg viewBox="0 0 32 32"><path d="M4 9h24v4H4zm4 4h3v13H8zm13 0h3v13h-3z" /></svg>'
                : '<svg viewBox="0 0 32 32"><path d="M8 4h16v12H8zm0 13h16v4H8zm2 3h3v8h-3zm9 0h3v8h-3z" /></svg>'
            }
          </span>
          <strong>${escapeHtml(item.id)}</strong>
          <small>${escapeHtml(statusLabel(item.status))}</small>
        </div>`
        )
        .join('')}
    </div>
  `;
}

function renderAvailabilityBox(av) {
  if (!av) {
    return `<div class="availability-box">Checking live availability for your selected time…</div>`;
  }
  if (!av.isAvailable) {
    return `
      <div class="availability-box bad">
        <div>${escapeHtml(av.unavailableReason || 'Not available for the selected time.')}</div>
        <div class="small" style="margin-top:4px;font-weight:500;">
          Currently free for this slot: <strong>${av.tableCount}/${av.totalTables} tables</strong> and <strong>${av.chairCount}/${av.totalChairs} chairs</strong>.
        </div>
      </div>
    `;
  }
  return `
    <div class="availability-box ok">
      <div>Available! ${av.tableCount} table(s) &amp; ${av.chairCount} chair(s) free for this slot.</div>
      <div class="small" style="margin-top:4px;font-weight:500;">Will allocate:</div>
      <div class="allocation-pills">
        ${av.suggestedAllocation
          .map(
            (id) => `<span class="item-pill ${id.startsWith('T') ? 'table' : 'chair'}">${escapeHtml(id)}</span>`
          )
          .join('')}
      </div>
    </div>
  `;
}

export async function renderBookView(container, ctx) {
  const cfg = ctx.config;
  const nowMs = ctx.getEffectiveNowMs();
  container.classList.toggle('booking-mode-ontime', draft.mode === 'ontime');
  container.classList.toggle('booking-mode-prebook', draft.mode === 'prebook');
  container.classList.remove('prebooking-theme');

  if (draft.initializedForMode !== draft.mode) {
    const defaults = buildDefaultTimes(draft.mode, nowMs);
    draft.date = defaults.date;
    draft.startTime = defaults.startTime;
    draft.endTime = defaults.endTime;
    draft.initializedForMode = draft.mode;
  } else if (draft.mode === 'ontime') {
    // Keep on-time defaults fresh if tab stayed open overnight or past start time
    const todayKey = formatDateInput(nowMs);
    const [sh, sm] = String(draft.startTime || '00:00').split(':').map(Number);
    const draftStartMs = draft.date === todayKey
      ? new Date(new Date(nowMs).getFullYear(), new Date(nowMs).getMonth(), new Date(nowMs).getDate(), sh || 0, sm || 0, 0, 0).getTime()
      : 0;
    const isStaleDate = draft.date !== todayKey;
    const isTooOld = Math.abs(nowMs - draftStartMs) > 8 * 60 * 1000;
    if (isStaleDate || isTooOld) {
      const defaults = buildDefaultTimes('ontime', nowMs);
      draft.date = defaults.date;
      draft.startTime = defaults.startTime;
      if (isStaleDate || draft.endTime <= draft.startTime) {
        draft.endTime = defaults.endTime;
      }
    }
  }

  const pay = cfg.paymentInfo;

  container.innerHTML = `
    <section class="card">
      <div class="booking-page-intro">
        <p>${draft.mode === 'ontime' ? 'YOUR SPOT IS READY' : 'MAKE A PLAN. CLAIM YOUR SPACE.'}</p>
        <h2 class="page-title">${draft.mode === 'ontime' ? 'BOOK FOR NOW' : 'RESERVE A SPOT'}</h2>
      </div>
      <div class="segmented" role="tablist" aria-label="Booking type">
        <button type="button" class="${draft.mode === 'ontime' ? 'active' : ''}" data-mode="ontime" role="tab" aria-selected="${draft.mode === 'ontime'}">
          On-Time Booking
          <small>Take now &amp; scan QR</small>
        </button>
        <button type="button" class="${draft.mode === 'prebook' ? 'active' : ''}" data-mode="prebook" role="tab" aria-selected="${draft.mode === 'prebook'}">
          Pre-Booking
          <small>2–24 hrs ahead · ₹${pay.amountInr}</small>
        </button>
      </div>
    </section>

    <section class="card">
      <div class="card-title-row">
        <h2>Live Availability</h2>
        <span class="muted small">7:00 AM – 7:45 PM</span>
      </div>
      ${renderInventoryMini(cfg.inventory)}
    </section>

    <form id="booking-form" class="card" novalidate>
      <div class="card-title-row">
        <h2>${draft.mode === 'ontime' ? '1. Select Tables & Chairs' : '1. Pre-Book Furniture'}</h2>
        <span class="badge ${draft.mode === 'prebook' ? 'badge-prebooked' : 'badge-active'}">
          Max 1 Table · 5 Chairs
        </span>
      </div>

      ${
        draft.mode === 'prebook'
          ? `<div class="notice notice-warn" style="margin-bottom:12px;">
              Pre-booking is allowed from <strong>1 day (24 hrs) before</strong> up to <strong>2 hours before</strong> your required time. No QR scanning is needed now — scan when your booking time starts!
            </div>`
          : `<div class="notice notice-info" style="margin-bottom:12px;">
              One student can hold up to <strong>1 table and 5 chairs</strong> until returned to Security. After booking, you will scan each allocated QR code.
            </div>`
      }

      <div class="stepper-row">
        <div class="stepper-info">
          <strong>Study Tables</strong>
          <span>Max 1 per student (${cfg.limits.TOTAL_TABLES} total)</span>
        </div>
        <div class="stepper">
          <button type="button" class="stepper-btn" id="tbl-dec" aria-label="Decrease tables">−</button>
          <span class="stepper-val" id="tbl-val">${draft.tableCount}</span>
          <button type="button" class="stepper-btn" id="tbl-inc" aria-label="Increase tables">+</button>
        </div>
      </div>

      <div class="stepper-row">
        <div class="stepper-info">
          <strong>Chairs</strong>
          <span>Max 5 per student (${cfg.limits.TOTAL_CHAIRS} total)</span>
        </div>
        <div class="stepper">
          <button type="button" class="stepper-btn" id="chr-dec" aria-label="Decrease chairs">−</button>
          <span class="stepper-val" id="chr-val">${draft.chairCount}</span>
          <button type="button" class="stepper-btn" id="chr-inc" aria-label="Increase chairs">+</button>
        </div>
      </div>

      <div class="form-grid" style="margin-top:12px;">
        <div class="field">
          <label for="bk-date">Date</label>
          <input id="bk-date" type="date" value="${escapeHtml(draft.date)}" ${draft.mode === 'ontime' ? 'readonly' : ''} required />
        </div>
        <div class="form-row-2">
          <div class="field">
            <label for="bk-start">Taking Time</label>
            <input id="bk-start" type="time" min="07:00" max="19:44" value="${escapeHtml(draft.startTime)}" required />
          </div>
          <div class="field">
            <label for="bk-end">Return Time (max 7:45 PM)</label>
            <input id="bk-end" type="time" min="07:15" max="19:45" value="${escapeHtml(draft.endTime)}" required />
          </div>
        </div>
      </div>

      <div id="availability-slot-box">
        ${renderAvailabilityBox(draft.lastAvailability)}
      </div>

      <hr style="border:0;border-top:1px solid var(--border);margin:18px 0;" />

      <h2 style="margin-bottom:12px;">2. Student Details</h2>
      <div class="form-grid">
        <div class="field">
          <label for="st-id">Student ID / Register No.</label>
          <input id="st-id" type="text" placeholder="e.g. IT24015" value="${escapeHtml(draft.studentId)}" required autocomplete="off" />
        </div>
        <div class="field">
          <label for="st-name">Full Name</label>
          <input id="st-name" type="text" placeholder="Enter your full name" value="${escapeHtml(draft.name)}" required autocomplete="name" />
        </div>
        <div class="field">
          <label for="st-phone">Phone Number (10 digits)</label>
          <input id="st-phone" type="tel" inputmode="numeric" maxlength="10" placeholder="e.g. 9876543210" value="${escapeHtml(draft.phone)}" required autocomplete="tel" />
        </div>
        <div class="form-row-2">
          <div class="field">
            <label for="st-dept">Department</label>
            <select id="st-dept" required>
              ${cfg.departments
                .map(
                  (d) => `<option value="${escapeHtml(d)}" ${draft.department === d ? 'selected' : ''}>${escapeHtml(d)}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="st-year">Year</label>
            <select id="st-year" required>
              ${cfg.years
                .map(
                  (y) => `<option value="${escapeHtml(y)}" ${draft.year === y ? 'selected' : ''}>${escapeHtml(y)}</option>`
                )
                .join('')}
            </select>
          </div>
        </div>
      </div>

      ${
        draft.mode === 'prebook'
          ? `
        <div class="payment-card" style="margin-top:16px;">
          <div class="payment-head">
            <strong>3. College Pre-Booking Fee</strong>
            <span class="fee-badge">₹${pay.amountInr}</span>
          </div>
          <p class="small prebooking-payment-copy" style="margin:0 0 10px;">
            Pay ₹${pay.amountInr} to the college account below, then enter your Transaction ID / UTR to confirm.
          </p>
          <div class="bank-details">
            <div class="bank-row">
              <span>Account Name</span>
              <strong>${escapeHtml(pay.accountName)}</strong>
            </div>
            <div class="bank-row">
              <span>UPI ID</span>
              <span>
                <strong class="mono">${escapeHtml(pay.upiId)}</strong>
                <button type="button" class="copy-mini" data-copy="${escapeHtml(pay.upiId)}">Copy</button>
              </span>
            </div>
            <div class="bank-row">
              <span>Account No.</span>
              <span>
                <strong class="mono">${escapeHtml(pay.accountNo)}</strong>
                <button type="button" class="copy-mini" data-copy="${escapeHtml(pay.accountNo)}">Copy</button>
              </span>
            </div>
            <div class="bank-row">
              <span>IFSC / Bank</span>
              <strong class="mono">${escapeHtml(pay.ifsc)}</strong>
            </div>
          </div>
          <div class="field">
            <label for="tx-id">Transaction ID / UTR Number *</label>
            <input id="tx-id" type="text" placeholder="e.g. 436012345678 or UPI ref" value="${escapeHtml(draft.transactionId)}" required autocomplete="off" />
          </div>
        </div>`
          : ''
      }

      <div id="booking-form-error" class="notice notice-danger hidden" style="margin-top:12px;"></div>

      <button type="submit" id="booking-submit-btn" class="btn btn-primary btn-block" style="margin-top:16px;">
        ${draft.mode === 'ontime' ? 'Allocate & Scan QR Codes' : `Confirm Pre-Booking (₹${pay.amountInr} Paid)`}
      </button>
    </form>
  `;

  // Wire mode toggle
  container.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setBookingMode(btn.dataset.mode);
      renderBookView(container, ctx);
    });
  });

  // Wire copy buttons
  container.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', () => copyText(btn.dataset.copy, 'Copied'));
  });

  const syncSteppers = () => {
    container.querySelector('#tbl-val').textContent = String(draft.tableCount);
    container.querySelector('#chr-val').textContent = String(draft.chairCount);
    container.querySelector('#tbl-dec').disabled = draft.tableCount <= 0;
    container.querySelector('#tbl-inc').disabled = draft.tableCount >= 1;
    container.querySelector('#chr-dec').disabled = draft.chairCount <= 0;
    container.querySelector('#chr-inc').disabled = draft.chairCount >= 5;
  };

  let availTimer = null;
  const refreshAvailability = async () => {
    const slotBox = container.querySelector('#availability-slot-box');
    const submitBtn = container.querySelector('#booking-submit-btn');
    if (!slotBox) return;

    const params = new URLSearchParams({
      mode: draft.mode,
      tables: String(draft.tableCount),
      chairs: String(draft.chairCount),
      date: draft.date,
      startTime: draft.startTime,
      endTime: draft.endTime
    });
    try {
      const av = await ctx.api(`/api/availability?${params.toString()}`);
      draft.lastAvailability = av;
      slotBox.innerHTML = renderAvailabilityBox(av);
      if (submitBtn) submitBtn.disabled = !av.isAvailable;
    } catch (err) {
      slotBox.innerHTML = `<div class="availability-box bad">${escapeHtml(err.message)}</div>`;
      if (submitBtn) submitBtn.disabled = true;
    }
  };

  const scheduleAvailability = () => {
    clearTimeout(availTimer);
    availTimer = setTimeout(refreshAvailability, 120);
  };

  syncSteppers();
  refreshAvailability();

  container.querySelector('#tbl-dec').addEventListener('click', () => {
    if (draft.tableCount > 0) { draft.tableCount -= 1; syncSteppers(); scheduleAvailability(); }
  });
  container.querySelector('#tbl-inc').addEventListener('click', () => {
    if (draft.tableCount < 1) { draft.tableCount += 1; syncSteppers(); scheduleAvailability(); }
  });
  container.querySelector('#chr-dec').addEventListener('click', () => {
    if (draft.chairCount > 0) { draft.chairCount -= 1; syncSteppers(); scheduleAvailability(); }
  });
  container.querySelector('#chr-inc').addEventListener('click', () => {
    if (draft.chairCount < 5) { draft.chairCount += 1; syncSteppers(); scheduleAvailability(); }
  });

  const bindInput = (id, key, reloadAvail = false) => {
    const el = container.querySelector(id);
    if (!el) return;
    el.addEventListener('input', () => {
      draft[key] = el.value;
      if (reloadAvail) scheduleAvailability();
    });
    el.addEventListener('change', () => {
      draft[key] = el.value;
      if (reloadAvail) scheduleAvailability();
    });
  };

  bindInput('#bk-date', 'date', true);
  bindInput('#bk-start', 'startTime', true);
  bindInput('#bk-end', 'endTime', true);
  bindInput('#st-id', 'studentId');
  bindInput('#st-name', 'name');
  bindInput('#st-phone', 'phone');
  bindInput('#st-dept', 'department');
  bindInput('#st-year', 'year');
  bindInput('#tx-id', 'transactionId');

  container.querySelector('#booking-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = container.querySelector('#booking-form-error');
    const submitBtn = container.querySelector('#booking-submit-btn');
    errBox.classList.add('hidden');
    submitBtn.disabled = true;
    const origText = submitBtn.textContent;
    submitBtn.textContent = 'Processing…';

    try {
      // Unlock audio on user gesture so overdue alarm plays reliably later!
      unlockAudio();
      requestNotificationPermission();

      const payload = {
        mode: draft.mode,
        tableCount: draft.tableCount,
        chairCount: draft.chairCount,
        date: draft.date,
        startTime: draft.startTime,
        endTime: draft.endTime,
        transactionId: draft.transactionId,
        student: {
          studentId: draft.studentId,
          name: draft.name,
          phone: draft.phone,
          department: draft.department,
          year: draft.year
        }
      };

      const res = await ctx.api('/api/bookings', {
        method: 'POST',
        body: JSON.stringify(payload)
      });

      ctx.saveMyBooking(res.booking, res.accessKey);
      draft.transactionId = '';

      if (draft.mode === 'ontime') {
        showToast(`Allocated ${res.booking.items.map((i) => i.id).join(', ')}! Scan QR codes now.`, 'ok', 4000);
        ctx.navigate('pass');
        openCheckoutScanner(res.booking, res.accessKey, ctx);
      } else {
        showToast(`Pre-booking ${res.booking.code} confirmed!`, 'ok', 4500);
        ctx.navigate('pass');
      }
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
      submitBtn.disabled = false;
      submitBtn.textContent = origText;
      errBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });
}

export function renderPassView(container, ctx) {
  const b = ctx.myBooking;
  const key = ctx.myBookingKey;
  const nowMs = ctx.getEffectiveNowMs();

  const pageHeadingHtml = b
    ? `<section class="card page-heading-card">
        <p class="page-heading-kicker">YOUR CAMPUS SPACE</p>
        <h2 class="page-title">MY BOOKING</h2>
      </section>`
    : '';
  let activeSectionHtml = '';
  if (b) {
    const heroCls = b.isOverdue ? 'is-overdue' : `is-${b.status}`;
    let timerBlock = '';
    if (b.status === 'active') {
      const rem = b.endMs - nowMs;
      timerBlock = `
        <div class="countdown-box">
          <div class="small" style="opacity:0.9;">${rem <= 0 ? 'OVERDUE BY' : 'TIME REMAINING TO RETURN'}</div>
          <div class="countdown-time" id="pass-countdown">${formatDuration(rem)}</div>
        </div>
      `;
    } else if (b.status === 'prebooked') {
      const untilStart = b.startMs - nowMs;
      timerBlock = `
        <div class="countdown-box">
          <div class="small" style="opacity:0.9;">${b.canCheckIn ? 'CHECK-IN OPEN NOW' : 'STARTS IN'}</div>
          <div class="countdown-time" id="pass-countdown">${b.canCheckIn ? 'Scan QR' : formatDuration(Math.max(0, untilStart))}</div>
        </div>
      `;
    } else if (b.status === 'pending_scan') {
      const ttl = Math.max(0, (b.expiresAtMs || nowMs) - nowMs);
      timerBlock = `
        <div class="countdown-box">
          <div class="small" style="opacity:0.9;">COMPLETE QR SCAN WITHIN</div>
          <div class="countdown-time" id="pass-countdown">${formatDuration(ttl)}</div>
        </div>
      `;
    }

    activeSectionHtml = `
      <section class="pass-hero ${heroCls}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="badge" style="background:rgba(255,255,255,0.22);color:#fff;">
            ${escapeHtml(statusLabel(b.status, b.isOverdue))}
          </span>
          <span class="small" style="opacity:0.9;">${b.mode === 'prebook' ? 'Pre-Booking' : 'On-Time'}</span>
        </div>
        <div class="pass-code mono">${escapeHtml(b.code)}</div>
        <div class="small" style="opacity:0.92;">
          ${escapeHtml(formatDatePretty(b.dateKey))} · ${escapeHtml(formatTime12(b.startTime))} – ${escapeHtml(formatTime12(b.endTime))}
        </div>
        ${timerBlock}
      </section>

      <section class="card">
        <div class="card-title-row">
          <h3>Allocated Tables &amp; Chairs</h3>
          <span class="muted small">${b.scannedCount}/${b.totalItemCount} scanned</span>
        </div>
        ${b.items
          .map((it) => {
            const cls = it.returnedAtMs ? 'returned' : it.scannedAtMs ? 'done' : '';
            const state = it.returnedAtMs
              ? 'Returned ✓'
              : it.scannedAtMs
              ? 'Checked Out ✓'
              : 'Waiting for QR scan';
            return `
              <div class="checklist-item ${cls}">
                <div>
                  <strong>${escapeHtml(it.label)} (${escapeHtml(it.id)})</strong>
                  <div class="muted small mono">${escapeHtml(it.qrPayload)}</div>
                </div>
                <span class="small" style="font-weight:700;">${escapeHtml(state)}</span>
              </div>
            `;
          })
          .join('')}

        ${
          b.status === 'pending_scan'
            ? `<button type="button" class="btn btn-primary btn-block" id="pass-scan-btn">Scan Allocated QR Codes</button>`
            : ''
        }
        ${
          b.status === 'prebooked'
            ? b.canCheckIn
              ? `<button type="button" class="btn btn-primary btn-block" id="pass-scan-btn">Check In — Scan Allocated QR Codes</button>`
              : `<div class="notice notice-warn">Your pre-booking is confirmed! QR check-in opens <strong>15 minutes before ${escapeHtml(formatTime12(b.startTime))}</strong>.</div>`
            : ''
        }
        ${
          b.status === 'active'
            ? `<div class="notice ${b.isOverdue ? 'notice-danger' : 'notice-info'}">
                ${
                  b.isOverdue
                    ? '<strong>Return time is over!</strong> Please take all unreturned tables and chairs to the Security desk so they can scan them back.'
                    : 'Bring your tables and chairs to the <strong>Security desk</strong> when finished. Security will scan the QR codes to mark them returned.'
                }
              </div>`
            : ''
        }
      </section>

      ${
        b.status === 'active'
          ? `
        <section class="card">
          <h3>Overdue Return Alarm</h3>
          <p class="muted small" style="margin:6px 0 12px;">
            Keep this page open or add it to your phone home screen. An alarm sounds automatically when your return time is over.
          </p>
          <div class="form-row-2">
            <button type="button" class="btn btn-secondary btn-sm" id="test-alarm-btn">Test Alarm Sound</button>
            <button type="button" class="btn btn-secondary btn-sm" id="enable-notif-btn">Enable Alerts</button>
          </div>
          ${
            b.isOverdue
              ? `<button type="button" class="btn btn-danger-outline btn-block btn-sm" id="snooze-alarm-btn" style="margin-top:8px;">Silence Alarm for 2 Minutes</button>`
              : ''
          }
        </section>`
          : ''
      }

      <section class="card">
        <h3 style="margin-bottom:10px;">Student &amp; Booking Details</h3>
        <div class="detail-list">
          <div class="detail-row"><span>Student Name</span><strong>${escapeHtml(b.student.name)}</strong></div>
          <div class="detail-row"><span>Student ID</span><strong class="mono">${escapeHtml(b.student.studentId)}</strong></div>
          <div class="detail-row"><span>Department</span><strong>${escapeHtml(b.student.department)}</strong></div>
          <div class="detail-row"><span>Year</span><strong>${escapeHtml(b.student.year)}</strong></div>
          <div class="detail-row"><span>Phone</span><strong class="mono">${escapeHtml(b.student.phone)}</strong></div>
          ${
            b.payment
              ? `
            <div class="detail-row"><span>Pre-Booking Fee</span><strong>₹${b.payment.amountInr} (${b.payment.verified ? 'Verified' : 'Pending Verify'})</strong></div>
            <div class="detail-row"><span>Transaction ID</span><strong class="mono">${escapeHtml(b.payment.transactionId)}</strong></div>`
              : ''
          }
        </div>

        <div class="booking-actions" style="margin-top:14px;">
          ${
            b.status === 'pending_scan' || b.status === 'prebooked'
              ? `<button type="button" class="btn btn-danger-outline btn-sm" id="pass-cancel-btn">Cancel Booking</button>`
              : ''
          }
          <button type="button" class="btn btn-secondary btn-sm" id="pass-clear-local-btn">Switch / Find Another Booking</button>
        </div>
      </section>
    `;
  }

  container.innerHTML = `
    ${pageHeadingHtml}
    ${activeSectionHtml}

    <section class="card lookup-card">
      <h2 class="page-title">${b ? 'Look Up Another Booking' : 'Find My Booking / Pre-Booking Check-In'}</h2>
      <p class="muted small lookup-description">
        Enter your Booking Code (e.g. <strong>SS-AB12C</strong>) or your Student ID &amp; Phone Number to open your pass and scan QR codes.
      </p>
      <form id="lookup-form" class="form-grid lookup-form">
        <div class="field">
          <label for="lk-code">Booking Code</label>
          <input id="lk-code" type="text" placeholder="SS-XXXXX" autocomplete="off" />
        </div>
        <div class="muted small lookup-or">— OR —</div>
        <div class="field">
          <label for="lk-sid">Student ID</label>
          <input id="lk-sid" type="text" placeholder="IT24015" autocomplete="off" />
        </div>
        <div class="field">
          <label for="lk-phone">Phone (10 digits)</label>
          <input id="lk-phone" type="tel" inputmode="numeric" maxlength="10" placeholder="9876543210" />
        </div>
        <button type="submit" class="btn btn-primary btn-block">Find Booking</button>
      </form>

      ${
        lookupResults
          ? `<div style="margin-top:12px;">
              ${lookupResults
                .map(
                  (entry, idx) => `
                <div class="booking-record">
                  <div class="booking-record-head">
                    <div>
                      <strong class="mono">${escapeHtml(entry.booking.code)}</strong>
                      <div class="muted small">${escapeHtml(formatDatePretty(entry.booking.dateKey))} · ${escapeHtml(formatTime12(entry.booking.startTime))}–${escapeHtml(formatTime12(entry.booking.endTime))}</div>
                    </div>
                    <span class="badge badge-${entry.booking.isOverdue ? 'overdue' : entry.booking.status}">${escapeHtml(statusLabel(entry.booking.status, entry.booking.isOverdue))}</span>
                  </div>
                  <div class="small">Items: <strong>${entry.booking.items.map((i) => i.id).join(', ')}</strong></div>
                  <button type="button" class="btn btn-secondary btn-sm" style="margin-top:8px;" data-open-lookup="${idx}">Open Pass</button>
                </div>`
                )
                .join('')}
            </div>`
          : ''
      }
    </section>
  `;

  container.querySelector('#pass-scan-btn')?.addEventListener('click', () => {
    unlockAudio();
    openCheckoutScanner(b, key, ctx);
  });

  container.querySelector('#test-alarm-btn')?.addEventListener('click', () => {
    testAlarmSound();
    showToast('Alarm sound unlocked & tested!', 'ok');
  });

  container.querySelector('#enable-notif-btn')?.addEventListener('click', async () => {
    const res = await requestNotificationPermission();
    showToast(
      res === 'granted' ? 'Browser notifications enabled!' : `Notification status: ${res}`,
      res === 'granted' ? 'ok' : 'warn'
    );
  });

  container.querySelector('#snooze-alarm-btn')?.addEventListener('click', () => {
    snoozeAlarm(2);
    showToast('Alarm silenced for 2 minutes.', 'warn');
  });

  container.querySelector('#pass-cancel-btn')?.addEventListener('click', async () => {
    if (!confirm(`Cancel booking ${b.code}?`)) return;
    try {
      const res = await ctx.api(`/api/bookings/${b.id}/cancel`, {
        method: 'POST',
        headers: { 'x-booking-key': key }
      });
      ctx.saveMyBooking(res.booking, key);
      showToast('Booking cancelled.', 'ok');
      renderPassView(container, ctx);
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  container.querySelector('#pass-clear-local-btn')?.addEventListener('click', () => {
    ctx.clearMyBooking();
    lookupResults = null;
    renderPassView(container, ctx);
  });

  container.querySelector('#lookup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = container.querySelector('#lk-code').value.trim();
    const studentId = container.querySelector('#lk-sid').value.trim();
    const phone = container.querySelector('#lk-phone').value.trim();
    try {
      const res = await ctx.api('/api/bookings/lookup', {
        method: 'POST',
        body: JSON.stringify({ code, studentId, phone })
      });
      if (res.bookings.length === 1) {
        ctx.saveMyBooking(res.bookings[0].booking, res.bookings[0].accessKey);
        lookupResults = null;
        showToast(`Loaded booking ${res.bookings[0].booking.code}`, 'ok');
      } else {
        lookupResults = res.bookings;
      }
      renderPassView(container, ctx);
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  container.querySelectorAll('[data-open-lookup]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = lookupResults[Number(btn.dataset.openLookup)];
      if (entry) {
        ctx.saveMyBooking(entry.booking, entry.accessKey);
        lookupResults = null;
        renderPassView(container, ctx);
      }
    });
  });
}

export function renderScanView(container, ctx) {
  const res = lastScanIdentifyResult;
  container.classList.add('scan-page');

  container.innerHTML = `
    <section class="card scan-identify-card" style="text-align:center;">
      <div style="width:64px;height:64px;border-radius:18px;background:var(--primary-soft);color:var(--primary);display:grid;place-items:center;margin:0 auto 12px;">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />
          <rect x="7" y="7" width="10" height="10" rx="1" />
        </svg>
      </div>
      <h2 class="page-title">Identify Table or Chair QR</h2>
      <p class="muted" style="margin:6px 0 16px;">
        Scan the QR code stuck on any study table (T1–T3) or chair (C1–C6) to identify it and check its live availability.
      </p>
      <button type="button" class="btn btn-primary btn-block scan-camera-button" id="open-identify-scanner">Open Camera QR Scanner</button>
    </section>

    ${
      res
        ? `
      <section class="card">
        <div class="card-title-row">
          <h3>${escapeHtml(res.label)} (${escapeHtml(res.id)})</h3>
          <span class="badge badge-${res.status === 'available' ? 'active' : res.status === 'overdue' ? 'overdue' : 'pending_scan'}">
            ${escapeHtml(statusLabel(res.status))}
          </span>
        </div>
        <div class="detail-list">
          <div class="detail-row"><span>Furniture Type</span><strong style="text-transform:capitalize;">${escapeHtml(res.type)}</strong></div>
          <div class="detail-row"><span>Unit ID</span><strong class="mono">${escapeHtml(res.id)}</strong></div>
          <div class="detail-row"><span>QR Payload</span><strong class="mono small">${escapeHtml(res.qrPayload)}</strong></div>
          ${
            res.occupiedUntilMs
              ? `<div class="detail-row"><span>Booked Until</span><strong>${escapeHtml(formatTime12(res.occupiedUntilMs))}</strong></div>`
              : ''
          }
        </div>
      </section>`
        : ''
    }

    <section class="card scan-inventory-card">
      <div class="card-title-row">
        <h3>All Furniture Units</h3>
        <span class="muted small">Tap to inspect</span>
      </div>
      <div class="inv-grid scan-inventory-grid">
        ${ctx.config.inventory
          .map(
            (item) => `
          <button type="button" class="inv-chip is-${escapeHtml(item.status)}" data-identify-id="${escapeHtml(item.id)}" style="cursor:pointer;">
            ${escapeHtml(item.id)}
            <small>${escapeHtml(statusLabel(item.status))}</small>
          </button>`
          )
          .join('')}
      </div>
    </section>
  `;

  const identifyCode = async (rawCode) => {
    const data = await ctx.api(`/api/qr/identify?code=${encodeURIComponent(rawCode)}`);
    lastScanIdentifyResult = data.item;
    renderScanView(container, ctx);
    return data.item;
  };

  container.querySelector('#open-identify-scanner').addEventListener('click', () => {
    openScanner({
      title: 'Identify Furniture QR',
      subtitle: 'Point camera at any table or chair QR code',
      onScan: async (rawCode) => {
        const item = await identifyCode(rawCode);
        return {
          ok: true,
          feedback: `Identified ${item.label} (${item.id}) — ${statusLabel(item.status)}`,
          closeAfterMs: 900
        };
      }
    });
  });

  container.querySelectorAll('[data-identify-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await identifyCode(btn.dataset.identifyId);
      } catch (err) {
        showToast(err.message, 'err');
      }
    });
  });
}
