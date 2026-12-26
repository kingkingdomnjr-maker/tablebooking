process.env.TZ = 'Asia/Kolkata';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { loadStore, saveStore } = require('./db');
const { getQrSvg } = require('./qr');
const {
  INVENTORY,
  INVENTORY_MAP,
  DEPARTMENTS,
  YEARS,
  LIMITS,
  formatDateKey,
  formatTimeHHMM,
  isWithinOperatingWindow,
  parseLocalDateTime,
  normalizePhone,
  normalizeStudentId,
  parseQrPayload,
  expireStalePendingScans,
  getAvailability,
  getStudentUsage,
  validateOperatingWindowForBooking,
  validateStudentDetails,
  decorateBooking,
  getLiveInventoryStatus
} = require('./logic');

// Lightweight .env loader (no external dependency needed)
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'security';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'CampusGuard@2026';

const PAYMENT_INFO = {
  amountInr: LIMITS.PREBOOK_FEE_INR,
  accountName: process.env.COLLEGE_ACCOUNT_NAME || 'College Study Facility Fund',
  upiId: process.env.COLLEGE_UPI_ID || 'college.study@upi',
  accountNo: process.env.COLLEGE_ACCOUNT_NO || '123456789012',
  ifsc: process.env.COLLEGE_IFSC || 'SBIN0001234',
  bankName: process.env.COLLEGE_BANK_NAME || 'State Bank of India (Campus Branch)'
};

const app = express();
app.use(express.json({ limit: '1mb' }));

let store = loadStore();
const adminSessions = new Map(); // token -> { username, createdAtMs, expiresAtMs }
const sseClients = new Set();

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function getEffectiveNowMs() {
  return Date.now() + Number(store.settings.timeOffsetMs || 0);
}

function getEffectiveNowDate() {
  return new Date(getEffectiveNowMs());
}

function persistAndBroadcast(reason = 'update') {
  saveStore(store);
  broadcastEvent(reason);
}

function broadcastEvent(reason = 'update') {
  const payload = JSON.stringify({
    reason,
    serverNowMs: getEffectiveNowMs(),
    timeOffsetMs: Number(store.settings.timeOffsetMs || 0)
  });
  for (const res of sseClients) {
    try {
      res.write(`data: ${payload}\n\n`);
    } catch {
      sseClients.delete(res);
    }
  }
}

function runHousekeeping() {
  const changed = expireStalePendingScans(store.bookings, getEffectiveNowMs());
  if (changed) {
    persistAndBroadcast('expiry');
  }
}

setInterval(runHousekeeping, 30 * 1000).unref();

function safeCompare(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateBookingCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 5; i += 1) {
    suffix += chars[crypto.randomInt(0, chars.length)];
  }
  return `SS-${suffix}`;
}

function getAdminToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return null;
}

function requireAdmin(req, res, next) {
  const token = getAdminToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Security login required.' });
  }
  const session = adminSessions.get(token);
  if (!session || Date.now() > session.expiresAtMs) {
    if (session) adminSessions.delete(token);
    return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  }
  req.adminSession = session;
  req.adminToken = token;
  next();
}

function sanitizePublicBooking(booking, nowMs) {
  const decorated = decorateBooking(booking, nowMs);
  return {
    id: decorated.id,
    code: decorated.code,
    mode: decorated.mode,
    status: decorated.status,
    student: {
      studentId: decorated.student.studentId,
      name: decorated.student.name,
      department: decorated.student.department,
      year: decorated.student.year,
      phoneLast4: decorated.student.phone.slice(-4)
    },
    items: decorated.items,
    startMs: decorated.startMs,
    endMs: decorated.endMs,
    dateKey: decorated.dateKey,
    startTime: decorated.startTime,
    endTime: decorated.endTime,
    createdAtMs: decorated.createdAtMs,
    expiresAtMs: decorated.expiresAtMs,
    checkedInAtMs: decorated.checkedInAtMs,
    returnedAtMs: decorated.returnedAtMs,
    payment: decorated.payment
      ? {
          amountInr: decorated.payment.amountInr,
          transactionId: decorated.payment.transactionId,
          verified: decorated.payment.verified
        }
      : null,
    isOverdue: decorated.isOverdue,
    overdueMinutes: decorated.overdueMinutes,
    remainingMs: decorated.remainingMs,
    unreturnedIds: decorated.unreturnedIds,
    scannedCount: decorated.scannedCount,
    totalItemCount: decorated.totalItemCount,
    returnedCount: decorated.returnedCount,
    canCheckIn: decorated.canCheckIn
  };
}

function sanitizeOwnBooking(booking, nowMs) {
  // Returned only to the booking holder (via secret accessKey or exact ID+Phone lookup)
  return decorateBooking(booking, nowMs);
}

function verifyBookingOwner(booking, req) {
  const key = req.headers['x-booking-key'] || req.body?.accessKey || req.query?.accessKey;
  if (key && safeCompare(key, booking.accessKey)) return true;
  const studentId = req.body?.studentId || req.query?.studentId;
  const phone = req.body?.phone || req.query?.phone;
  if (studentId && phone) {
    return (
      normalizeStudentId(studentId) === normalizeStudentId(booking.student.studentId) &&
      normalizePhone(phone) === normalizePhone(booking.student.phone)
    );
  }
  return false;
}

// ---------- Serve Local Vendor & Static Assets ----------
app.get('/vendor/jsQR.js', (_req, res) => {
  const filePath = path.join(__dirname, '..', 'node_modules', 'jsqr', 'dist', 'jsQR.js');
  if (fs.existsSync(filePath)) {
    res.sendFile(filePath);
  } else {
    res.status(404).send('// jsQR not installed');
  }
});

app.use(express.static(path.join(__dirname, '..', 'public')));

// ---------- Server-Sent Events (Live Sync) ----------
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(
    `data: ${JSON.stringify({
      reason: 'connected',
      serverNowMs: getEffectiveNowMs(),
      timeOffsetMs: Number(store.settings.timeOffsetMs || 0)
    })}\n\n`
  );

  sseClients.add(res);
  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
      sseClients.delete(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
  });
});

// ---------- Public Meta & Live Status ----------
app.get('/api/config', (_req, res) => {
  runHousekeeping();
  const nowDate = getEffectiveNowDate();
  const nowMs = nowDate.getTime();
  res.json({
    serverNowMs: nowMs,
    timeOffsetMs: Number(store.settings.timeOffsetMs || 0),
    isDemoClock: Number(store.settings.timeOffsetMs || 0) !== 0,
    isOpenNow: isWithinOperatingWindow(nowDate),
    departments: DEPARTMENTS,
    years: YEARS,
    limits: LIMITS,
    paymentInfo: PAYMENT_INFO,
    inventory: getLiveInventoryStatus(store.bookings, nowMs).map((it) => ({
      id: it.id,
      type: it.type,
      label: it.label,
      status: it.status,
      occupiedUntilMs: it.currentBooking?.endMs || null
    }))
  });
});

// ---------- Identify Any QR Code ----------
app.get('/api/qr/identify', (req, res) => {
  runHousekeeping();
  const raw = req.query.code;
  const item = parseQrPayload(raw);
  if (!item) {
    return res.status(404).json({ error: 'Unrecognized QR code. Please scan an official study table or chair QR.' });
  }
  const nowMs = getEffectiveNowMs();
  const live = getLiveInventoryStatus(store.bookings, nowMs).find((i) => i.id === item.id);

  // Publicly return only non-personal status
  return res.json({
    item: {
      id: item.id,
      type: item.type,
      label: item.label,
      qrPayload: item.qrPayload,
      status: live?.status || 'available',
      occupiedUntilMs: live?.currentBooking?.endMs || null,
      bookingCode: live?.currentBooking?.code || null
    }
  });
});

// ---------- Real QR SVG Generator ----------
app.get('/api/qr/svg/:id', async (req, res) => {
  const item = INVENTORY_MAP.get(String(req.params.id || '').toUpperCase());
  if (!item) {
    return res.status(404).json({ error: 'Item not found.' });
  }
  try {
    const svg = await getQrSvg(item.qrPayload);
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(svg);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to generate QR code.' });
  }
});

// ---------- Availability Check ----------
app.get('/api/availability', (req, res) => {
  runHousekeeping();
  const mode = req.query.mode === 'prebook' ? 'prebook' : 'ontime';
  const tablesRequested = Math.max(0, parseInt(req.query.tables || '0', 10) || 0);
  const chairsRequested = Math.max(0, parseInt(req.query.chairs || '0', 10) || 0);
  const dateStr = String(req.query.date || '');
  const startTimeStr = String(req.query.startTime || '');
  const endTimeStr = String(req.query.endTime || '');

  const nowDate = getEffectiveNowDate();
  const nowMs = nowDate.getTime();

  const startDate = parseLocalDateTime(dateStr, startTimeStr);
  const endDate = parseLocalDateTime(dateStr, endTimeStr);
  if (!startDate || !endDate) {
    return res.status(400).json({ error: 'Please select a valid date, taking time, and return time.' });
  }

  const windowError = validateOperatingWindowForBooking(mode, startDate, endDate, nowDate);
  const availability = getAvailability(store.bookings, startDate.getTime(), endDate.getTime(), nowMs);

  const quantityOk =
    tablesRequested <= LIMITS.MAX_TABLES_PER_STUDENT &&
    chairsRequested <= LIMITS.MAX_CHAIRS_PER_STUDENT &&
    tablesRequested + chairsRequested >= 1;

  const hasEnoughTables = availability.tableCount >= tablesRequested;
  const hasEnoughChairs = availability.chairCount >= chairsRequested;
  const isAvailable = quantityOk && !windowError && hasEnoughTables && hasEnoughChairs;

  let unavailableReason = null;
  if (windowError) {
    unavailableReason = windowError;
  } else if (tablesRequested > LIMITS.MAX_TABLES_PER_STUDENT || chairsRequested > LIMITS.MAX_CHAIRS_PER_STUDENT) {
    unavailableReason = 'Each student can book at most 1 table and 5 chairs until returned.';
  } else if (tablesRequested + chairsRequested < 1) {
    unavailableReason = 'Please select at least 1 table or chair.';
  } else if (!hasEnoughTables && !hasEnoughChairs) {
    unavailableReason = `Not enough tables or chairs available for this time (${availability.tableCount} table(s), ${availability.chairCount} chair(s) free).`;
  } else if (!hasEnoughTables) {
    unavailableReason =
      availability.tableCount === 0
        ? 'No tables are available for the selected time slot.'
        : `Only ${availability.tableCount} table(s) available for the selected time slot.`;
  } else if (!hasEnoughChairs) {
    unavailableReason =
      availability.chairCount === 0
        ? 'No chairs are available for the selected time slot.'
        : `Only ${availability.chairCount} chair(s) available for the selected time slot.`;
  }

  const suggestedTables = availability.availableTables.slice(0, tablesRequested).map((t) => t.id);
  const suggestedChairs = availability.availableChairs.slice(0, chairsRequested).map((c) => c.id);

  return res.json({
    serverNowMs: nowMs,
    isOpenNow: isWithinOperatingWindow(nowDate),
    isAvailable,
    unavailableReason,
    tableCount: availability.tableCount,
    chairCount: availability.chairCount,
    totalTables: availability.totalTables,
    totalChairs: availability.totalChairs,
    availableTableIds: availability.availableTables.map((t) => t.id),
    availableChairIds: availability.availableChairs.map((c) => c.id),
    suggestedAllocation: isAvailable ? [...suggestedTables, ...suggestedChairs] : []
  });
});

// ---------- Create Booking (On-Time or Pre-Booking) ----------
app.post('/api/bookings', (req, res) => {
  runHousekeeping();
  const mode = req.body?.mode === 'prebook' ? 'prebook' : 'ontime';
  const tableCount = Number(req.body?.tableCount ?? 0);
  const chairCount = Number(req.body?.chairCount ?? 0);
  const dateStr = String(req.body?.date || '');
  const startTimeStr = String(req.body?.startTime || '');
  const endTimeStr = String(req.body?.endTime || '');
  const transactionId = String(req.body?.transactionId || '').trim();

  if (!Number.isInteger(tableCount) || !Number.isInteger(chairCount)) {
    return res.status(400).json({ error: 'Table and chair counts must be whole numbers.' });
  }
  if (tableCount < 0 || chairCount < 0 || tableCount + chairCount < 1) {
    return res.status(400).json({ error: 'Select at least 1 table or chair to book.' });
  }
  if (tableCount > LIMITS.MAX_TABLES_PER_STUDENT) {
    return res.status(400).json({ error: 'Each student can book a maximum of 1 table at a time.' });
  }
  if (chairCount > LIMITS.MAX_CHAIRS_PER_STUDENT) {
    return res.status(400).json({ error: 'Each student can book a maximum of 5 chairs at a time.' });
  }

  const studentResult = validateStudentDetails(req.body?.student);
  if (studentResult.error) {
    return res.status(400).json({ error: studentResult.error });
  }
  const student = studentResult.student;

  const nowDate = getEffectiveNowDate();
  const nowMs = nowDate.getTime();
  const startDate = parseLocalDateTime(dateStr, startTimeStr);
  const endDate = parseLocalDateTime(dateStr, endTimeStr);
  if (!startDate || !endDate) {
    return res.status(400).json({ error: 'Please select a valid date, taking time, and return time.' });
  }

  const windowError = validateOperatingWindowForBooking(mode, startDate, endDate, nowDate);
  if (windowError) {
    return res.status(400).json({ error: windowError });
  }

  // Enforce per-student active/unreturned limit (1 table & 5 chairs until returned)
  const usage = getStudentUsage(
    store.bookings,
    student.studentId,
    student.phone,
    startDate.getTime(),
    endDate.getTime(),
    nowMs
  );
  if (usage.tables + tableCount > LIMITS.MAX_TABLES_PER_STUDENT) {
    return res.status(409).json({
      error: `Limit reached: Student ${student.studentId} already has ${usage.tables} table(s) booked/unreturned. Maximum is 1 table until returned.`
    });
  }
  if (usage.chairs + chairCount > LIMITS.MAX_CHAIRS_PER_STUDENT) {
    return res.status(409).json({
      error: `Limit reached: Student ${student.studentId} already has ${usage.chairs} chair(s) booked/unreturned. Maximum is 5 chairs until returned.`
    });
  }

  // Pre-booking fee transaction ID validation
  let payment = null;
  if (mode === 'prebook') {
    const cleanTx = transactionId.replace(/\s+/g, '').toUpperCase();
    if (!cleanTx || cleanTx.length < 6 || !/^[A-Z0-9._-]+$/.test(cleanTx)) {
      return res.status(400).json({
        error: `Please enter a valid Transaction ID / UTR for the ₹${LIMITS.PREBOOK_FEE_INR} pre-booking payment (minimum 6 characters).`
      });
    }
    const dupTx = store.bookings.find(
      (b) =>
        b.payment &&
        b.status !== 'cancelled' &&
        b.status !== 'expired' &&
        b.payment.transactionId.toUpperCase() === cleanTx
    );
    if (dupTx) {
      return res.status(409).json({
        error: 'This Transaction ID has already been used for another booking.'
      });
    }
    payment = {
      amountInr: LIMITS.PREBOOK_FEE_INR,
      transactionId: cleanTx,
      verified: false
    };
  }

  // Check real availability and allocate specific items
  const availability = getAvailability(store.bookings, startDate.getTime(), endDate.getTime(), nowMs);
  if (availability.tableCount < tableCount || availability.chairCount < chairCount) {
    return res.status(409).json({
      error: `Insufficient furniture available (${availability.tableCount} table(s) and ${availability.chairCount} chair(s) free for this slot).`
    });
  }

  const allocatedTables = availability.availableTables.slice(0, tableCount);
  const allocatedChairs = availability.availableChairs.slice(0, chairCount);
  const items = [...allocatedTables, ...allocatedChairs].map((it) => ({
    id: it.id,
    type: it.type,
    label: it.label,
    qrPayload: it.qrPayload,
    scannedAtMs: null,
    returnedAtMs: null,
    returnedBy: null
  }));

  let code = generateBookingCode();
  while (store.bookings.some((b) => b.code === code)) {
    code = generateBookingCode();
  }

  const booking = {
    id: crypto.randomUUID(),
    code,
    accessKey: crypto.randomBytes(16).toString('hex'),
    mode,
    status: mode === 'prebook' ? 'prebooked' : 'pending_scan',
    student,
    items,
    dateKey: formatDateKey(startDate),
    startTime: formatTimeHHMM(startDate),
    endTime: formatTimeHHMM(endDate),
    startMs: startDate.getTime(),
    endMs: endDate.getTime(),
    createdAtMs: nowMs,
    expiresAtMs: mode === 'ontime' ? nowMs + LIMITS.PENDING_SCAN_TTL_MS : null,
    checkedInAtMs: null,
    returnedAtMs: null,
    payment
  };

  store.bookings.unshift(booking);
  persistAndBroadcast('booking_created');

  return res.status(201).json({
    booking: sanitizeOwnBooking(booking, nowMs),
    accessKey: booking.accessKey
  });
});

// ---------- Student Lookup (for Pre-booking Check-in / Pass Recovery) ----------
app.post('/api/bookings/lookup', (req, res) => {
  runHousekeeping();
  const code = String(req.body?.code || '').trim().toUpperCase();
  const studentId = normalizeStudentId(req.body?.studentId);
  const phone = normalizePhone(req.body?.phone);
  const nowMs = getEffectiveNowMs();

  let matches = [];
  if (code) {
    matches = store.bookings.filter((b) => b.code.toUpperCase() === code);
  } else if (studentId && phone.length === 10) {
    matches = store.bookings.filter(
      (b) =>
        normalizeStudentId(b.student.studentId) === studentId &&
        normalizePhone(b.student.phone) === phone
    );
  } else {
    return res.status(400).json({ error: 'Enter your Booking Code OR both Student ID and 10-digit Phone Number.' });
  }

  if (matches.length === 0) {
    return res.status(404).json({ error: 'No booking found matching those details.' });
  }

  return res.json({
    bookings: matches.slice(0, 10).map((b) => ({
      booking: sanitizeOwnBooking(b, nowMs),
      accessKey: b.accessKey
    }))
  });
});

// ---------- Get Single Booking Status (for holder / live alarm sync) ----------
app.get('/api/bookings/:id', (req, res) => {
  runHousekeeping();
  const booking = store.bookings.find((b) => b.id === req.params.id);
  if (!booking) {
    return res.status(404).json({ error: 'Booking not found.' });
  }
  const nowMs = getEffectiveNowMs();
  if (verifyBookingOwner(booking, req)) {
    return res.json({ booking: sanitizeOwnBooking(booking, nowMs), serverNowMs: nowMs });
  }
  return res.json({ booking: sanitizePublicBooking(booking, nowMs), serverNowMs: nowMs });
});

// ---------- Student Cancel Pending / Pre-booking ----------
app.post('/api/bookings/:id/cancel', (req, res) => {
  runHousekeeping();
  const booking = store.bookings.find((b) => b.id === req.params.id);
  if (!booking) return res.status(404).json({ error: 'Booking not found.' });
  if (!verifyBookingOwner(booking, req)) {
    return res.status(403).json({ error: 'Unauthorized to cancel this booking.' });
  }
  if (booking.status !== 'pending_scan' && booking.status !== 'prebooked') {
    return res.status(400).json({ error: 'Only un-scanned bookings can be cancelled. Active items must be returned at Security.' });
  }
  booking.status = 'cancelled';
  booking.cancelledAtMs = getEffectiveNowMs();
  persistAndBroadcast('booking_cancelled');
  return res.json({ booking: sanitizeOwnBooking(booking, getEffectiveNowMs()) });
});

// ---------- Student Scan QR to Take Possession (On-time OR Pre-book Check-in) ----------
app.post('/api/bookings/:id/scan-checkout', (req, res) => {
  runHousekeeping();
  const booking = store.bookings.find((b) => b.id === req.params.id);
  if (!booking) return res.status(404).json({ error: 'Booking not found.' });
  if (!verifyBookingOwner(booking, req)) {
    return res.status(403).json({ error: 'Unauthorized to scan for this booking.' });
  }

  const nowDate = getEffectiveNowDate();
  const nowMs = nowDate.getTime();

  if (booking.status === 'expired') {
    return res.status(410).json({ error: 'This booking session expired before QR scanning was completed. Please book again.' });
  }
  if (booking.status === 'returned' || booking.status === 'cancelled') {
    return res.status(400).json({ error: `Booking is already ${booking.status}.` });
  }
  if (booking.status === 'active') {
    return res.json({ message: 'All allocated items are already scanned and active!', booking: sanitizeOwnBooking(booking, nowMs) });
  }

  if (!isWithinOperatingWindow(nowDate)) {
    return res.status(400).json({ error: 'Tables and chairs cannot be taken after 7:45 PM until 7:00 AM.' });
  }

  if (booking.status === 'prebooked') {
    if (nowMs < booking.startMs - LIMITS.CHECKIN_EARLY_MS) {
      const earlyAt = new Date(booking.startMs - LIMITS.CHECKIN_EARLY_MS);
      return res.status(400).json({
        error: `Too early to check in. QR scanning opens 15 minutes before your booking (at ${formatTimeHHMM(earlyAt)}).`
      });
    }
    if (nowMs > booking.endMs) {
      return res.status(400).json({ error: 'This pre-booking time window has already ended.' });
    }
  }

  const item = parseQrPayload(req.body?.qrCode);
  if (!item) {
    return res.status(400).json({ error: 'Unrecognized QR code. Please scan an official table or chair QR code.' });
  }

  const allocatedEntry = booking.items.find((it) => it.id === item.id);
  if (!allocatedEntry) {
    const expectedList = booking.items.map((it) => it.id).join(', ');
    return res.status(409).json({
      error: `Scanned ${item.label} (${item.id}), which is NOT allocated to this booking. Please scan: ${expectedList}.`
    });
  }

  if (allocatedEntry.scannedAtMs) {
    return res.json({
      message: `${item.label} (${item.id}) is already scanned.`,
      alreadyScanned: true,
      scannedItem: item,
      booking: sanitizeOwnBooking(booking, nowMs)
    });
  }

  // Ensure the physical item isn't currently held unreturned by someone else
  const heldByOther = store.bookings.find(
    (b) =>
      b.id !== booking.id &&
      b.status === 'active' &&
      b.items.some((it) => it.id === item.id && !it.returnedAtMs)
  );
  if (heldByOther) {
    return res.status(409).json({
      error: `${item.label} (${item.id}) has not been scanned back as returned by Security yet. Please ask Security to clear it.`
    });
  }

  allocatedEntry.scannedAtMs = nowMs;
  const allScanned = booking.items.every((it) => Boolean(it.scannedAtMs));
  if (allScanned) {
    booking.status = 'active';
    booking.checkedInAtMs = nowMs;
    booking.expiresAtMs = null;
  }

  persistAndBroadcast(allScanned ? 'booking_activated' : 'item_scanned');

  return res.json({
    message: allScanned
      ? `All items scanned! ${booking.items.map((i) => i.id).join(', ')} are now checked out. Return by ${booking.endTime}.`
      : `Scanned ${item.label} (${item.id}). ${booking.items.filter((i) => !i.scannedAtMs).length} remaining.`,
    allScanned,
    scannedItem: item,
    booking: sanitizeOwnBooking(booking, nowMs)
  });
});

// ---------- Security Admin Auth ----------
app.post('/api/admin/login', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  if (!safeCompare(username, ADMIN_USERNAME) || !safeCompare(password, ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  const token = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  adminSessions.set(token, {
    username,
    createdAtMs: now,
    expiresAtMs: now + SESSION_TTL_MS
  });

  return res.json({
    token,
    username,
    expiresAtMs: now + SESSION_TTL_MS
  });
});

app.post('/api/admin/logout', requireAdmin, (req, res) => {
  adminSessions.delete(req.adminToken);
  return res.json({ ok: true });
});

// ---------- Security Admin Dashboard ----------
app.get('/api/admin/dashboard', requireAdmin, (_req, res) => {
  runHousekeeping();
  const nowDate = getEffectiveNowDate();
  const nowMs = nowDate.getTime();

  const decorated = store.bookings.map((b) => decorateBooking(b, nowMs));
  const overdue = decorated
    .filter((b) => b.isOverdue)
    .sort((a, b) => a.endMs - b.endMs);
  const active = decorated
    .filter((b) => b.status === 'active' && !b.isOverdue)
    .sort((a, b) => a.endMs - b.endMs);
  const prebooked = decorated
    .filter((b) => b.status === 'prebooked')
    .sort((a, b) => a.startMs - b.startMs);
  const pendingScan = decorated
    .filter((b) => b.status === 'pending_scan')
    .sort((a, b) => b.createdAtMs - a.createdAtMs);
  const returned = decorated
    .filter((b) => b.status === 'returned')
    .sort((a, b) => (b.returnedAtMs || 0) - (a.returnedAtMs || 0))
    .slice(0, 50);

  return res.json({
    serverNowMs: nowMs,
    timeOffsetMs: Number(store.settings.timeOffsetMs || 0),
    isDemoClock: Number(store.settings.timeOffsetMs || 0) !== 0,
    isOpenNow: isWithinOperatingWindow(nowDate),
    paymentInfo: PAYMENT_INFO,
    inventory: getLiveInventoryStatus(store.bookings, nowMs),
    summary: {
      overdueCount: overdue.length,
      activeCount: active.length,
      prebookedCount: prebooked.length,
      pendingScanCount: pendingScan.length,
      returnedCount: store.bookings.filter((b) => b.status === 'returned').length
    },
    overdue,
    active,
    prebooked,
    pendingScan,
    returned
  });
});

// ---------- Security Admin: Scan QR to Return Table / Chair ----------
app.post('/api/admin/scan-return', requireAdmin, (req, res) => {
  runHousekeeping();
  const item = parseQrPayload(req.body?.qrCode);
  if (!item) {
    return res.status(400).json({ error: 'Unrecognized QR code. Please scan an official table or chair QR.' });
  }

  const nowMs = getEffectiveNowMs();
  const booking = store.bookings.find(
    (b) =>
      b.status === 'active' &&
      b.items.some((it) => it.id === item.id && !it.returnedAtMs)
  );

  if (!booking) {
    const pendingBooking = store.bookings.find(
      (b) =>
        b.status === 'pending_scan' &&
        b.items.some((it) => it.id === item.id)
    );
    if (pendingBooking) {
      return res.status(409).json({
        error: `${item.label} (${item.id}) is allocated to ${pendingBooking.student.name} (${pendingBooking.code}) who hasn't completed checkout scan yet.`
      });
    }
    return res.status(404).json({
      error: `${item.label} (${item.id}) is NOT currently checked out (already marked available).`
    });
  }

  const entry = booking.items.find((it) => it.id === item.id);
  entry.returnedAtMs = nowMs;
  entry.returnedBy = req.adminSession.username;

  const remaining = booking.items.filter((it) => !it.returnedAtMs);
  const completed = remaining.length === 0;
  if (completed) {
    booking.status = 'returned';
    booking.returnedAtMs = nowMs;
  }

  persistAndBroadcast(completed ? 'booking_returned' : 'item_returned');

  return res.json({
    message: completed
      ? `RETURN COMPLETE: ${item.label} (${item.id}) scanned. All items from ${booking.student.name} (${booking.student.studentId}) are returned!`
      : `Returned ${item.label} (${item.id}) for ${booking.student.name}. Still waiting for: ${remaining.map((r) => r.id).join(', ')}.`,
    completed,
    returnedItem: item,
    remainingIds: remaining.map((r) => r.id),
    booking: decorateBooking(booking, nowMs)
  });
});

// ---------- Security Admin: Verify Pre-booking Payment ----------
app.post('/api/admin/bookings/:id/verify-payment', requireAdmin, (req, res) => {
  const booking = store.bookings.find((b) => b.id === req.params.id);
  if (!booking || !booking.payment) {
    return res.status(404).json({ error: 'Pre-booking payment not found.' });
  }
  booking.payment.verified = Boolean(req.body?.verified !== false);
  booking.payment.verifiedAtMs = booking.payment.verified ? getEffectiveNowMs() : null;
  booking.payment.verifiedBy = booking.payment.verified ? req.adminSession.username : null;
  persistAndBroadcast('payment_verified');
  return res.json({ booking: decorateBooking(booking, getEffectiveNowMs()) });
});

// ---------- Security Admin: Cancel Booking ----------
app.post('/api/admin/bookings/:id/cancel', requireAdmin, (req, res) => {
  const booking = store.bookings.find((b) => b.id === req.params.id);
  if (!booking) return res.status(404).json({ error: 'Booking not found.' });
  if (booking.status === 'returned') {
    return res.status(400).json({ error: 'Already returned.' });
  }
  booking.status = 'cancelled';
  booking.cancelledAtMs = getEffectiveNowMs();
  booking.cancelledBy = req.adminSession.username;
  persistAndBroadcast('booking_cancelled');
  return res.json({ ok: true });
});

// ---------- Security Admin: Demo Clock Override (For Testing Hours/Alarms) ----------
app.post('/api/admin/clock', requireAdmin, (req, res) => {
  const action = req.body?.action;
  if (action === 'reset') {
    store.settings.timeOffsetMs = 0;
  } else if (action === 'set' && req.body?.targetIso) {
    const targetMs = new Date(req.body.targetIso).getTime();
    if (!Number.isFinite(targetMs)) {
      return res.status(400).json({ error: 'Invalid date/time.' });
    }
    store.settings.timeOffsetMs = targetMs - Date.now();
  } else if (action === 'shift' && Number.isFinite(Number(req.body?.minutes))) {
    store.settings.timeOffsetMs = Number(store.settings.timeOffsetMs || 0) + Number(req.body.minutes) * 60 * 1000;
  } else {
    return res.status(400).json({ error: 'Invalid clock action.' });
  }
  persistAndBroadcast('clock_changed');
  return res.json({
    serverNowMs: getEffectiveNowMs(),
    timeOffsetMs: store.settings.timeOffsetMs,
    isDemoClock: store.settings.timeOffsetMs !== 0,
    isOpenNow: isWithinOperatingWindow(getEffectiveNowDate())
  });
});

// ---------- SPA Fallback ----------
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API route not found.' });
  }
  return res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.listen(PORT, HOST, () => {
  const nowDate = getEffectiveNowDate();
  console.log(`\n================================================`);
  console.log(`  StudySeat Booking Server Running`);
  console.log(`  Local URL:  http://localhost:${PORT}`);
  console.log(`  Admin Path: http://localhost:${PORT}/#admin`);
  console.log(`  Admin User: ${ADMIN_USERNAME}`);
  console.log(`  Hours:      07:00 AM - 07:45 PM (${isWithinOperatingWindow(nowDate) ? 'OPEN' : 'CLOSED'})`);
  console.log(`  Inventory:  ${LIMITS.TOTAL_TABLES} Tables (T1-T3), ${LIMITS.TOTAL_CHAIRS} Chairs (C1-C6)`);
  console.log(`================================================\n`);
});
