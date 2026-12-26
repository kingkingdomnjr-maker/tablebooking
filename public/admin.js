import {
  escapeHtml,
  formatTime12,
  formatDatePretty,
  showToast,
  statusLabel
} from './utils.js';
import { openScanner } from './scanner.js';

let adminSubTab = 'overview';
let lastDashboard = null;

function openReturnScanner(ctx, onDone) {
  openScanner({
    title: 'Security Return QR Scanner',
    subtitle: 'Scan each returned table or chair QR code to check it back in',
    onScan: async (rawCode) => {
      const res = await ctx.api('/api/admin/scan-return', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ctx.adminToken}` },
        body: JSON.stringify({ qrCode: rawCode })
      });
      showToast(res.message, 'ok', 4200);
      if (onDone) await onDone();
      return {
        ok: true,
        feedback: res.message,
        checklistHtml: res.remainingIds?.length
          ? res.remainingIds.map((id) => `<span class="item-pill missing">Still missing: ${escapeHtml(id)}</span>`).join('')
          : `<span class="item-pill scanned">All items returned ✓</span>`
      };
    }
  });
}

function renderLoginScreen(container, ctx) {
  container.innerHTML = `
    <section class="card" style="max-width:420px;margin:20px auto;width:100%;">
      <div style="text-align:center;margin-bottom:16px;">
        <div style="width:54px;height:54px;border-radius:15px;background:#0f172a;color:#fff;display:grid;place-items:center;margin:0 auto 10px;">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          </svg>
        </div>
        <h2 class="page-title">Security &amp; Admin Portal</h2>
        <p class="muted small">Sign in with the security account to scan returned tables/chairs and view overdue students.</p>
      </div>

      <form id="admin-login-form" class="form-grid">
        <div class="field">
          <label for="adm-user">Username</label>
          <input id="adm-user" type="text" required autocomplete="username" placeholder="Enter username" />
        </div>
        <div class="field">
          <label for="adm-pass">Password</label>
          <input id="adm-pass" type="password" required autocomplete="current-password" placeholder="Enter password" />
        </div>
        <div id="adm-login-error" class="notice notice-danger hidden"></div>
        <button type="submit" class="btn btn-primary btn-block">Sign In to Security Portal</button>
      </form>
    </section>
  `;

  container.querySelector('#admin-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = container.querySelector('#adm-login-error');
    errBox.classList.add('hidden');
    const username = container.querySelector('#adm-user').value.trim();
    const password = container.querySelector('#adm-pass').value;
    try {
      const res = await ctx.api('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ username, password })
      });
      ctx.setAdminSession(res.token, res.username);
      showToast('Signed in to Security Portal', 'ok');
      renderAdminView(container, ctx);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });
}

function renderOverdueFrontPanel(overdue) {
  if (!overdue.length) {
    return `
      <section class="card" style="background:var(--ok-bg);border-color:var(--ok-border);">
        <div style="display:flex;align-items:center;gap:10px;color:var(--ok);">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
            <polyline points="22 4 12 14.01 9 11.01" />
          </svg>
          <div>
            <strong>All Active Returns On Time</strong>
            <div class="small">No overdue or unreturned tables/chairs right now.</div>
          </div>
        </div>
      </section>
    `;
  }

  return `
    <section class="overdue-alert-panel" aria-live="polite">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
        <div>
          <h2 style="color:var(--danger-dark);margin:0;">⚠ OVERDUE — NOT RETURNED (${overdue.length})</h2>
          <p class="small" style="margin:2px 0 0;color:var(--danger-dark);">
            Call the student immediately and scan items back when returned.
          </p>
        </div>
      </div>

      ${overdue
        .map(
          (b) => `
        <article class="overdue-card">
          <div class="overdue-top">
            <div>
              <strong style="font-size:1.05rem;">${escapeHtml(b.student.name)}</strong>
              <div class="small muted">
                <span class="mono">${escapeHtml(b.student.studentId)}</span> · ${escapeHtml(b.student.department)} · ${escapeHtml(b.student.year)}
              </div>
            </div>
            <span class="badge badge-overdue">${b.overdueMinutes} min late</span>
          </div>

          <div class="allocation-pills" style="margin-top:8px;">
            ${b.items
              .map((it) => {
                const returned = Boolean(it.returnedAtMs);
                return `<span class="item-pill ${returned ? 'returned' : 'missing'}">${escapeHtml(it.id)} ${returned ? 'Returned' : 'MISSING'}</span>`;
              })
              .join('')}
          </div>

          <div class="small" style="margin-top:8px;color:var(--text-secondary);">
            Due at: <strong>${escapeHtml(formatTime12(b.endTime))}</strong> (${escapeHtml(formatDatePretty(b.dateKey))}) · Code: <span class="mono">${escapeHtml(b.code)}</span>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <a class="phone-cta" href="tel:${escapeHtml(b.student.phone)}">
              📞 Call ${escapeHtml(b.student.phone)}
            </a>
            <button type="button" class="btn btn-secondary btn-sm" style="margin-top:8px;" data-admin-scan-return="1">
              Scan Return QR
            </button>
          </div>
        </article>`
        )
        .join('')}
    </section>
  `;
}

function renderBookingCard(b, showVerify = false, allowManualReturn = false) {
  return `
    <article class="booking-record">
      <div class="booking-record-head">
        <div>
          <strong>${escapeHtml(b.student.name)}</strong>
          <span class="mono muted small"> · ${escapeHtml(b.code)}</span>
          <div class="small muted">
            <span class="mono">${escapeHtml(b.student.studentId)}</span> · ${escapeHtml(b.student.department)} · ${escapeHtml(b.student.year)}
          </div>
          <div class="small" style="margin-top:3px;">
            Phone: <a href="tel:${escapeHtml(b.student.phone)}" class="mono" style="color:var(--primary);font-weight:700;">${escapeHtml(b.student.phone)}</a>
          </div>
        </div>
        <span class="badge badge-${b.isOverdue ? 'overdue' : b.status}">${escapeHtml(statusLabel(b.status, b.isOverdue))}</span>
      </div>

      <div class="small" style="margin:6px 0;">
        Slot: <strong>${escapeHtml(formatDatePretty(b.dateKey))} · ${escapeHtml(formatTime12(b.startTime))} – ${escapeHtml(formatTime12(b.endTime))}</strong>
      </div>

      <div class="allocation-pills">
        ${b.items
          .map((it) => {
            const cls = it.returnedAtMs ? 'returned' : it.scannedAtMs ? 'scanned' : it.type;
            const suffix = it.returnedAtMs ? '✓ Returned' : it.scannedAtMs ? 'Out' : 'Pending';
            return `<span class="item-pill ${cls}">${escapeHtml(it.id)} (${suffix})</span>`;
          })
          .join('')}
      </div>

      ${
        b.payment
          ? `<div class="notice notice-warn" style="margin-top:8px;">
              ₹${b.payment.amountInr} Pre-Booking Tx ID: <strong class="mono">${escapeHtml(b.payment.transactionId)}</strong>
              — <strong>${b.payment.verified ? 'Verified ✓' : 'Awaiting Verification'}</strong>
            </div>`
          : ''
      }

      <div class="booking-actions">
        ${
          showVerify && b.payment
            ? `<button type="button" class="btn btn-sm ${b.payment.verified ? 'btn-secondary' : 'btn-amber'}" data-verify-id="${escapeHtml(b.id)}" data-verify-val="${b.payment.verified ? '0' : '1'}">
                ${b.payment.verified ? 'Mark Unverified' : 'Verify ₹50 Payment'}
              </button>`
            : ''
        }
        ${
          allowManualReturn && b.status === 'active'
            ? b.items
                .filter((it) => !it.returnedAtMs)
                .map(
                  (it) => `<button type="button" class="btn btn-secondary btn-sm" data-manual-return-id="${escapeHtml(it.id)}">Return ${escapeHtml(it.id)}</button>`
                )
                .join('')
            : ''
        }
        ${
          b.status === 'prebooked' || b.status === 'pending_scan'
            ? `<button type="button" class="btn btn-danger-outline btn-sm" data-admin-cancel-id="${escapeHtml(b.id)}">Cancel</button>`
            : ''
        }
      </div>
    </article>
  `;
}

function renderQrSheet(inventory) {
  return `
    <section class="card">
      <div class="card-title-row no-print">
        <div>
          <h2>Printable QR Code Sheet (9 Units)</h2>
          <p class="muted small">Stick each QR code on its corresponding study table (T1–T3) or chair (C1–C6).</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="print-qr-btn">Print Sheet</button>
      </div>
      <div class="qr-sheet-grid">
        ${inventory
          .map(
            (item) => `
          <div class="qr-card">
            <img src="/api/qr/svg/${encodeURIComponent(item.id)}" alt="QR code for ${escapeHtml(item.label)}" />
            <strong>${escapeHtml(item.label)} (${escapeHtml(item.id)})</strong>
            <span class="mono">${escapeHtml(item.qrPayload)}</span>
          </div>`
          )
          .join('')}
      </div>
    </section>
  `;
}

function renderSettings(d) {
  const nowStr = new Date(d.serverNowMs).toLocaleString();
  const pay = d.paymentInfo;
  return `
    <section class="card">
      <h3>Demo / Testing Clock Override</h3>
      <p class="muted small" style="margin:6px 0 12px;">
        Current system time used by booking rules: <strong class="mono">${escapeHtml(nowStr)}</strong>
        (${d.isOpenNow ? 'OPEN 7:00 AM–7:45 PM' : 'CLOSED 7:45 PM–7:00 AM'}).
        ${d.isDemoClock ? '<strong style="color:var(--amber);"> [Demo Override Active]</strong>' : ''}
      </p>
      <div class="booking-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-clock="morning">Set Today 10:00 AM</button>
        <button type="button" class="btn btn-secondary btn-sm" data-clock="closed">Set Today 7:50 PM (Closed)</button>
        <button type="button" class="btn btn-secondary btn-sm" data-clock="plus60">+1 Hour</button>
        <button type="button" class="btn btn-secondary btn-sm" data-clock="plus180">+3 Hours</button>
        <button type="button" class="btn btn-primary btn-sm" data-clock="reset">Reset to Real Time</button>
      </div>
    </section>

    <section class="card">
      <h3 style="margin-bottom:10px;">College Pre-Booking Account Settings</h3>
      <div class="detail-list">
        <div class="detail-row"><span>Fee Amount</span><strong>₹${pay.amountInr}</strong></div>
        <div class="detail-row"><span>Account Name</span><strong>${escapeHtml(pay.accountName)}</strong></div>
        <div class="detail-row"><span>UPI ID</span><strong class="mono">${escapeHtml(pay.upiId)}</strong></div>
        <div class="detail-row"><span>Account No.</span><strong class="mono">${escapeHtml(pay.accountNo)}</strong></div>
        <div class="detail-row"><span>IFSC</span><strong class="mono">${escapeHtml(pay.ifsc)}</strong></div>
      </div>
      <p class="muted small" style="margin:10px 0 0;">Configure these values and admin login via your <code>.env</code> file on the server.</p>
    </section>
  `;
}

export async function renderAdminView(container, ctx) {
  if (!ctx.adminToken) {
    renderLoginScreen(container, ctx);
    return;
  }

  let d;
  try {
    d = await ctx.api('/api/admin/dashboard', {
      headers: { Authorization: `Bearer ${ctx.adminToken}` }
    });
    lastDashboard = d;
    ctx.setAdminOverdueCount(d.summary.overdueCount);
  } catch (err) {
    if (err.status === 401) {
      ctx.clearAdminSession();
      showToast('Session expired. Please sign in again.', 'warn');
      renderLoginScreen(container, ctx);
      return;
    }
    container.innerHTML = `<section class="card"><div class="notice notice-danger">${escapeHtml(err.message)}</div></section>`;
    return;
  }

  const tabs = [
    { id: 'overview', label: `Overview${d.summary.overdueCount ? ` (${d.summary.overdueCount}!)` : ''}` },
    { id: 'prebooked', label: `Pre-Books (${d.summary.prebookedCount})` },
    { id: 'inventory', label: 'Inventory' },
    { id: 'history', label: 'Returned' },
    { id: 'qr', label: 'QR Codes' },
    { id: 'settings', label: 'Settings' }
  ];

  let tabBody = '';
  if (adminSubTab === 'overview') {
    tabBody = `
      ${renderOverdueFrontPanel(d.overdue)}

      <div class="admin-kpi-grid">
        <div class="stat-tile">
          <span class="stat-label">Overdue</span>
          <div class="stat-num" style="color:${d.summary.overdueCount ? 'var(--danger)' : 'var(--text)'};">${d.summary.overdueCount}</div>
        </div>
        <div class="stat-tile">
          <span class="stat-label">Active Out</span>
          <div class="stat-num">${d.summary.activeCount}</div>
        </div>
        <div class="stat-tile">
          <span class="stat-label">Pre-Booked</span>
          <div class="stat-num">${d.summary.prebookedCount}</div>
        </div>
        <div class="stat-tile">
          <span class="stat-label">Returned Total</span>
          <div class="stat-num">${d.summary.returnedCount}</div>
        </div>
      </div>

      <section class="card">
        <div class="card-title-row">
          <h3>Active Check-Outs (Not Yet Due)</h3>
          <span class="muted small">${d.active.length} active</span>
        </div>
        ${
          d.active.length
            ? d.active.map((b) => renderBookingCard(b, false, true)).join('')
            : '<p class="muted small">No active on-time check-outs right now.</p>'
        }
      </section>

      ${
        d.pendingScan.length
          ? `<section class="card">
              <h3>Awaiting Student QR Scan (${d.pendingScan.length})</h3>
              ${d.pendingScan.map((b) => renderBookingCard(b, false, false)).join('')}
            </section>`
          : ''
      }
    `;
  } else if (adminSubTab === 'prebooked') {
    tabBody = `
      <section class="card">
        <div class="card-title-row">
          <h3>Upcoming Pre-Bookings</h3>
          <span class="muted small">Verify ₹50 Transaction IDs</span>
        </div>
        ${
          d.prebooked.length
            ? d.prebooked.map((b) => renderBookingCard(b, true, false)).join('')
            : '<p class="muted small">No pre-bookings right now.</p>'
        }
      </section>
    `;
  } else if (adminSubTab === 'inventory') {
    tabBody = `
      <section class="card">
        <h3 style="margin-bottom:12px;">Live Furniture Status (T1–T3, C1–C6)</h3>
        ${d.inventory
          .map(
            (it) => `
          <div class="checklist-item ${it.status === 'available' ? 'done' : ''}">
            <div>
              <strong>${escapeHtml(it.label)} (${escapeHtml(it.id)})</strong>
              <div class="muted small mono">${escapeHtml(it.qrPayload)}</div>
              ${
                it.currentBooking
                  ? `<div class="small">Holder: <strong>${escapeHtml(it.currentBooking.studentName)}</strong> (${escapeHtml(it.currentBooking.studentId)}) · until ${escapeHtml(formatTime12(it.currentBooking.endMs))}</div>`
                  : ''
              }
            </div>
            <span class="badge badge-${it.status === 'available' ? 'active' : it.status === 'overdue' ? 'overdue' : 'pending_scan'}">${escapeHtml(statusLabel(it.status))}</span>
          </div>`
          )
          .join('')}
      </section>
    `;
  } else if (adminSubTab === 'history') {
    tabBody = `
      <section class="card">
        <h3>Recently Returned Bookings</h3>
        ${
          d.returned.length
            ? d.returned.map((b) => renderBookingCard(b, false, false)).join('')
            : '<p class="muted small">No completed returns yet.</p>'
        }
      </section>
    `;
  } else if (adminSubTab === 'qr') {
    tabBody = renderQrSheet(d.inventory);
  } else if (adminSubTab === 'settings') {
    tabBody = renderSettings(d);
  }

  container.innerHTML = `
    <section class="card no-print">
      <div class="card-title-row" style="margin-bottom:10px;">
        <div>
          <h2 class="page-title">Security Admin Portal</h2>
          <p class="muted small">Signed in as <strong>${escapeHtml(ctx.adminUsername || 'security')}</strong></p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="admin-logout-btn">Sign Out</button>
      </div>
      <button type="button" class="btn btn-primary btn-block" id="admin-return-scan-btn">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
          <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />
          <rect x="7" y="7" width="10" height="10" rx="1" />
        </svg>
        Scan Returned Table / Chair QR
      </button>
    </section>

    <div class="segmented admin-tabs no-print" role="tablist">
      ${tabs
        .map(
          (t) => `<button type="button" class="${adminSubTab === t.id ? 'active' : ''}" data-admintab="${t.id}">${escapeHtml(t.label)}</button>`
        )
        .join('')}
    </div>

    ${tabBody}
  `;

  const reload = () => renderAdminView(container, ctx);

  container.querySelector('#admin-return-scan-btn')?.addEventListener('click', () => {
    openReturnScanner(ctx, reload);
  });

  container.querySelectorAll('[data-admin-scan-return]').forEach((btn) => {
    btn.addEventListener('click', () => openReturnScanner(ctx, reload));
  });

  container.querySelector('#admin-logout-btn')?.addEventListener('click', async () => {
    try {
      await ctx.api('/api/admin/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ctx.adminToken}` }
      });
    } catch {
      // ignore logout error
    }
    ctx.clearAdminSession();
    renderLoginScreen(container, ctx);
  });

  container.querySelectorAll('[data-admintab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      adminSubTab = btn.dataset.admintab;
      reload();
    });
  });

  container.querySelectorAll('[data-verify-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await ctx.api(`/api/admin/bookings/${btn.dataset.verifyId}/verify-payment`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.adminToken}` },
          body: JSON.stringify({ verified: btn.dataset.verifyVal === '1' })
        });
        showToast('Payment status updated.', 'ok');
        reload();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });
  });

  container.querySelectorAll('[data-manual-return-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.manualReturnId;
      if (!confirm(`Confirm ${id} has been physically returned?`)) return;
      try {
        const res = await ctx.api('/api/admin/scan-return', {
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.adminToken}` },
          body: JSON.stringify({ qrCode: id })
        });
        showToast(res.message, 'ok', 3800);
        reload();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });
  });

  container.querySelectorAll('[data-admin-cancel-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Cancel this booking?')) return;
      try {
        await ctx.api(`/api/admin/bookings/${btn.dataset.adminCancelId}/cancel`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.adminToken}` }
        });
        showToast('Booking cancelled.', 'ok');
        reload();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });
  });

  container.querySelector('#print-qr-btn')?.addEventListener('click', () => window.print());

  container.querySelectorAll('[data-clock]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const kind = btn.dataset.clock;
      const now = new Date();
      let payload = { action: 'reset' };
      if (kind === 'morning') {
        payload = { action: 'set', targetIso: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 0, 0).toISOString() };
      } else if (kind === 'closed') {
        payload = { action: 'set', targetIso: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 19, 50, 0).toISOString() };
      } else if (kind === 'plus60') {
        payload = { action: 'shift', minutes: 60 };
      } else if (kind === 'plus180') {
        payload = { action: 'shift', minutes: 180 };
      }
      try {
        await ctx.api('/api/admin/clock', {
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.adminToken}` },
          body: JSON.stringify(payload)
        });
        await ctx.refreshConfig();
        showToast('Clock updated!', 'ok');
        reload();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });
  });
}

export function getLastAdminDashboard() {
  return lastDashboard;
}
