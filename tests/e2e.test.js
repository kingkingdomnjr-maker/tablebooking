const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PORT = 3456;
const BASE = `http://127.0.0.1:${PORT}`;
const storePath = path.join(__dirname, '..', 'data', 'store.json');

async function req(urlPath, opts = {}) {
  const res = await fetch(`${BASE}${urlPath}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-json response
  }
  return { status: res.status, text, json };
}

async function waitForServer() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await req('/api/config');
      if (r.status === 200) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server did not start in time');
}

async function main() {
  const backup = fs.existsSync(storePath) ? fs.readFileSync(storePath, 'utf8') : null;
  if (fs.existsSync(storePath)) fs.unlinkSync(storePath);

  const server = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    await waitForServer();

    // Static & vendor check
    const html = await req('/');
    assert.equal(html.status, 200);
    assert.ok(html.text.includes('StudySeat'));

    const jsqr = await req('/vendor/jsQR.js');
    assert.equal(jsqr.status, 200);
    assert.ok(jsqr.text.length > 10000);

    // Real QR SVG generation
    const svg = await req('/api/qr/svg/T1');
    assert.equal(svg.status, 200);
    assert.ok(svg.text.includes('<svg'));

    // QR identify
    const idRes = await req('/api/qr/identify?code=STUDYSEAT:TABLE:T1');
    assert.equal(idRes.status, 200);
    assert.equal(idRes.json.item.id, 'T1');
    assert.equal(idRes.json.item.status, 'available');

    // Admin login negative & positive
    const badLogin = await req('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'security', password: 'wrong' })
    });
    assert.equal(badLogin.status, 401);

    const login = await req('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'security', password: 'CampusGuard@2026' })
    });
    assert.equal(login.status, 200);
    const adminHdr = { Authorization: `Bearer ${login.json.token}` };

    // Use today's date helper
    const today = new Date();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, '0');
    const d = String(today.getDate()).padStart(2, '0');
    const dateKey = `${y}-${m}-${d}`;

    // Test CLOSED window (7:50 PM)
    await req('/api/admin/clock', {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ action: 'set', targetIso: new Date(y, today.getMonth(), today.getDate(), 19, 50, 0).toISOString() })
    });
    const closedCfg = await req('/api/config');
    assert.equal(closedCfg.json.isOpenNow, false);

    const closedBk = await req('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'ontime',
        tableCount: 1,
        chairCount: 1,
        date: dateKey,
        startTime: '19:50',
        endTime: '20:30',
        student: { studentId: 'IT101', name: 'Riya', phone: '9876543210', department: 'B.Tech IT', year: '2nd Year' }
      })
    });
    assert.equal(closedBk.status, 400);

    // Set clock to 10:00 AM (OPEN)
    await req('/api/admin/clock', {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ action: 'set', targetIso: new Date(y, today.getMonth(), today.getDate(), 10, 0, 0).toISOString() })
    });

    // On-time booking: 1 table + 2 chairs
    const bk = await req('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'ontime',
        tableCount: 1,
        chairCount: 2,
        date: dateKey,
        startTime: '10:00',
        endTime: '11:30',
        student: { studentId: 'IT101', name: 'Riya', phone: '9876543210', department: 'B.Tech IT', year: '2nd Year' }
      })
    });
    assert.equal(bk.status, 201);
    assert.deepEqual(bk.json.booking.items.map((i) => i.id), ['T1', 'C1', 'C2']);
    const bkId = bk.json.booking.id;
    const bkKey = bk.json.accessKey;

    // Duplicate table by same student must fail (limit: 1 table until returned)
    const dupBk = await req('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'ontime',
        tableCount: 1,
        chairCount: 0,
        date: dateKey,
        startTime: '10:00',
        endTime: '11:00',
        student: { studentId: 'it101', name: 'Riya', phone: '9876543210', department: 'B.Tech IT', year: '2nd Year' }
      })
    });
    assert.equal(dupBk.status, 409);

    // Scanning wrong item T3 must fail
    const wrongScan = await req(`/api/bookings/${bkId}/scan-checkout`, {
      method: 'POST',
      headers: { 'x-booking-key': bkKey },
      body: JSON.stringify({ qrCode: 'STUDYSEAT:TABLE:T3' })
    });
    assert.equal(wrongScan.status, 409);

    // Scan allocated T1, C1, C2
    for (const qr of ['STUDYSEAT:TABLE:T1', 'STUDYSEAT:CHAIR:C1', 'STUDYSEAT:CHAIR:C2']) {
      const s = await req(`/api/bookings/${bkId}/scan-checkout`, {
        method: 'POST',
        headers: { 'x-booking-key': bkKey },
        body: JSON.stringify({ qrCode: qr })
      });
      assert.equal(s.status, 200);
    }
    const afterScan = await req(`/api/bookings/${bkId}`, { headers: { 'x-booking-key': bkKey } });
    assert.equal(afterScan.json.booking.status, 'active');

    // Pre-booking too soon (1 hr ahead) fails
    const soonPre = await req('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'prebook',
        tableCount: 1,
        chairCount: 1,
        date: dateKey,
        startTime: '11:00',
        endTime: '12:30',
        transactionId: 'UTR999888777',
        student: { studentId: 'CS202', name: 'Karthik', phone: '9123456780', department: 'CSE A', year: '3rd Year' }
      })
    });
    assert.equal(soonPre.status, 400);

    // Pre-booking without tx ID fails
    const noTxPre = await req('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'prebook',
        tableCount: 1,
        chairCount: 1,
        date: dateKey,
        startTime: '13:00',
        endTime: '14:30',
        transactionId: '',
        student: { studentId: 'CS202', name: 'Karthik', phone: '9123456780', department: 'CSE A', year: '3rd Year' }
      })
    });
    assert.equal(noTxPre.status, 400);

    // Valid pre-booking (3 hrs ahead with tx ID)
    const okPre = await req('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'prebook',
        tableCount: 1,
        chairCount: 2,
        date: dateKey,
        startTime: '13:00',
        endTime: '14:30',
        transactionId: 'UTR999888777',
        student: { studentId: 'CS202', name: 'Karthik', phone: '9123456780', department: 'CSE A', year: '3rd Year' }
      })
    });
    assert.equal(okPre.status, 201);
    assert.equal(okPre.json.booking.status, 'prebooked');
    assert.equal(okPre.json.booking.payment.amountInr, 50);

    // Admin verify payment
    const ver = await req(`/api/admin/bookings/${okPre.json.booking.id}/verify-payment`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ verified: true })
    });
    assert.equal(ver.status, 200);
    assert.equal(ver.json.booking.payment.verified, true);

    // Shift clock +2 hours (12:00 PM) -> Riya's booking (due 11:30 AM) is OVERDUE!
    await req('/api/admin/clock', {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ action: 'shift', minutes: 120 })
    });

    const dash = await req('/api/admin/dashboard', { headers: adminHdr });
    assert.equal(dash.status, 200);
    assert.equal(dash.json.summary.overdueCount, 1);
    assert.equal(dash.json.overdue[0].student.phone, '9876543210');
    assert.deepEqual(dash.json.overdue[0].unreturnedIds, ['T1', 'C1', 'C2']);

    // Partial return of T1 via security scanner
    const ret1 = await req('/api/admin/scan-return', {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ qrCode: 'STUDYSEAT:TABLE:T1' })
    });
    assert.equal(ret1.status, 200);
    assert.equal(ret1.json.completed, false);
    assert.deepEqual(ret1.json.remainingIds, ['C1', 'C2']);

    // Complete return of C1 and C2
    await req('/api/admin/scan-return', {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ qrCode: 'C1' })
    });
    const ret3 = await req('/api/admin/scan-return', {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ qrCode: 'C2' })
    });
    assert.equal(ret3.status, 200);
    assert.equal(ret3.json.completed, true);

    const dashAfter = await req('/api/admin/dashboard', { headers: adminHdr });
    assert.equal(dashAfter.json.summary.overdueCount, 0);
    assert.equal(dashAfter.json.summary.returnedCount, 1);

    console.log('ALL END-TO-END API FLOWS PASSED!');
  } finally {
    server.kill();
    await new Promise((r) => setTimeout(r, 200));
    if (backup !== null) fs.writeFileSync(storePath, backup, 'utf8');
    else if (fs.existsSync(storePath)) fs.unlinkSync(storePath);
  }
}

main().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
