const INVENTORY = [
  { id: 'T1', type: 'table', label: 'Table 1', qrPayload: 'STUDYSEAT:TABLE:T1' },
  { id: 'T2', type: 'table', label: 'Table 2', qrPayload: 'STUDYSEAT:TABLE:T2' },
  { id: 'T3', type: 'table', label: 'Table 3', qrPayload: 'STUDYSEAT:TABLE:T3' },
  { id: 'C1', type: 'chair', label: 'Chair 1', qrPayload: 'STUDYSEAT:CHAIR:C1' },
  { id: 'C2', type: 'chair', label: 'Chair 2', qrPayload: 'STUDYSEAT:CHAIR:C2' },
  { id: 'C3', type: 'chair', label: 'Chair 3', qrPayload: 'STUDYSEAT:CHAIR:C3' },
  { id: 'C4', type: 'chair', label: 'Chair 4', qrPayload: 'STUDYSEAT:CHAIR:C4' },
  { id: 'C5', type: 'chair', label: 'Chair 5', qrPayload: 'STUDYSEAT:CHAIR:C5' },
  { id: 'C6', type: 'chair', label: 'Chair 6', qrPayload: 'STUDYSEAT:CHAIR:C6' }
];

const INVENTORY_MAP = new Map(INVENTORY.map((item) => [item.id, item]));

const DEPARTMENTS = [
  'B.Tech IT',
  'CSE A',
  'CSE B',
  'Civil',
  'EEE',
  'EC',
  'MCA'
];

const YEARS = ['1st Year', '2nd Year', '3rd Year', '4th Year'];

const LIMITS = {
  MAX_TABLES_PER_STUDENT: 1,
  MAX_CHAIRS_PER_STUDENT: 5,
  TOTAL_TABLES: 3,
  TOTAL_CHAIRS: 6,
  OPEN_HOUR: 7,
  OPEN_MINUTE: 0,
  CLOSE_HOUR: 19,
  CLOSE_MINUTE: 45, // 7:45 PM
  PREBOOK_MIN_LEAD_MS: 2 * 60 * 60 * 1000, // 2 hours before
  PREBOOK_MAX_LEAD_MS: 24 * 60 * 60 * 1000, // 1 day before
  PENDING_SCAN_TTL_MS: 15 * 60 * 1000, // 15 min to complete QR scan on walk-in
  CHECKIN_EARLY_MS: 15 * 60 * 1000, // Can check in 15 min before pre-booked slot
  PREBOOK_FEE_INR: Number(process.env.PREBOOK_FEE_INR || 50)
};

const OPEN_MINUTES = LIMITS.OPEN_HOUR * 60 + LIMITS.OPEN_MINUTE; // 420
const CLOSE_MINUTES = LIMITS.CLOSE_HOUR * 60 + LIMITS.CLOSE_MINUTE; // 1185

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatTimeHHMM(date) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function getMinutesOfDay(date) {
  return date.getHours() * 60 + date.getMinutes();
}

function isWithinOperatingWindow(date) {
  const mins = getMinutesOfDay(date);
  return mins >= OPEN_MINUTES && mins < CLOSE_MINUTES;
}

function isValidReturnTime(date) {
  const mins = getMinutesOfDay(date);
  return mins > OPEN_MINUTES && mins <= CLOSE_MINUTES;
}

function isSameLocalDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function parseLocalDateTime(dateStr, timeStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null;
  if (!/^\d{2}:\d{2}$/.test(String(timeStr || ''))) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31 || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  const dt = new Date(y, m - 1, d, hh, mm, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
    return null;
  }
  return dt;
}

function normalizePhone(phone) {
  return String(phone || '').replace(/[^\d]/g, '').slice(-10);
}

function normalizeStudentId(id) {
  return String(id || '').trim().toUpperCase();
}

function parseQrPayload(raw) {
  if (!raw) return null;
  let text = String(raw).trim();

  // If scanned payload is a URL with ?qr=... or #qr=...
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const q = url.searchParams.get('qr') || url.searchParams.get('item');
      if (q) text = q.trim();
    } catch {
      // Ignore URL parse error and continue
    }
  }

  const upper = text.toUpperCase();
  const structured = upper.match(/^STUDYSEAT:(TABLE|CHAIR):(T[1-3]|C[1-6])$/);
  if (structured) {
    const item = INVENTORY_MAP.get(structured[2]);
    if (item && item.type.toUpperCase() === structured[1]) {
      return item;
    }
  }

  if (INVENTORY_MAP.has(upper)) {
    return INVENTORY_MAP.get(upper);
  }

  return null;
}

function intervalsOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

function expireStalePendingScans(bookings, nowMs) {
  let changed = false;
  for (const b of bookings) {
    if (b.status === 'pending_scan' && b.expiresAtMs && nowMs > b.expiresAtMs) {
      b.status = 'expired';
      b.expiredAtMs = nowMs;
      changed = true;
    }
  }
  return changed;
}

/**
 * Returns the set of item IDs blocked during [startMs, endMs]
 */
function getBlockedItemIds(bookings, startMs, endMs, nowMs, excludeBookingId = null) {
  const blocked = new Set();

  for (const b of bookings) {
    if (b.id === excludeBookingId) continue;
    if (b.status === 'returned' || b.status === 'cancelled' || b.status === 'expired') {
      continue;
    }

    const unreturnedItems = b.items.filter((it) => !it.returnedAtMs);
    if (unreturnedItems.length === 0) continue;

    if (b.status === 'active') {
      // Active unreturned items block NOW until returned, and block any overlapping slot.
      // If already overdue (nowMs >= b.endMs), they still physically occupy the seat until security scans them back!
      const effectiveEnd = Math.max(b.endMs, nowMs + 60 * 60 * 1000);
      if (intervalsOverlap(startMs, endMs, b.startMs, effectiveEnd)) {
        for (const it of unreturnedItems) blocked.add(it.id);
      }
      continue;
    }

    if (b.status === 'pending_scan') {
      if (b.expiresAtMs && nowMs > b.expiresAtMs) continue;
      if (intervalsOverlap(startMs, endMs, b.startMs, b.endMs)) {
        for (const it of unreturnedItems) blocked.add(it.id);
      }
      continue;
    }

    if (b.status === 'prebooked') {
      if (intervalsOverlap(startMs, endMs, b.startMs, b.endMs)) {
        for (const it of unreturnedItems) blocked.add(it.id);
      }
    }
  }

  return blocked;
}

function getAvailability(bookings, startMs, endMs, nowMs, excludeBookingId = null) {
  const blocked = getBlockedItemIds(bookings, startMs, endMs, nowMs, excludeBookingId);
  const availableTables = INVENTORY.filter((i) => i.type === 'table' && !blocked.has(i.id));
  const availableChairs = INVENTORY.filter((i) => i.type === 'chair' && !blocked.has(i.id));

  return {
    availableTables,
    availableChairs,
    blockedIds: Array.from(blocked),
    tableCount: availableTables.length,
    chairCount: availableChairs.length,
    totalTables: LIMITS.TOTAL_TABLES,
    totalChairs: LIMITS.TOTAL_CHAIRS
  };
}

/**
 * Returns how many tables/chairs a student currently holds or has overlapping reservations for.
 */
function getStudentUsage(bookings, studentId, phone, startMs, endMs, nowMs) {
  const normId = normalizeStudentId(studentId);
  const normPhone = normalizePhone(phone);

  let tables = 0;
  let chairs = 0;
  const matchingBookings = [];

  for (const b of bookings) {
    if (b.status === 'returned' || b.status === 'cancelled' || b.status === 'expired') continue;
    if (b.status === 'pending_scan' && b.expiresAtMs && nowMs > b.expiresAtMs) continue;

    const idMatch = normId && normalizeStudentId(b.student.studentId) === normId;
    const phoneMatch = normPhone && normPhone.length >= 10 && normalizePhone(b.student.phone) === normPhone;
    if (!idMatch && !phoneMatch) continue;

    const unreturned = b.items.filter((it) => !it.returnedAtMs);
    if (unreturned.length === 0) continue;

    let counts = false;
    if (b.status === 'active' || b.status === 'pending_scan') {
      // Held right now until returned!
      counts = true;
    } else if (b.status === 'prebooked') {
      if (startMs != null && endMs != null && intervalsOverlap(startMs, endMs, b.startMs, b.endMs)) {
        counts = true;
      }
    }

    if (counts) {
      matchingBookings.push(b);
      for (const it of unreturned) {
        if (it.type === 'table') tables += 1;
        else chairs += 1;
      }
    }
  }

  return { tables, chairs, matchingBookings };
}

function validateOperatingWindowForBooking(mode, startDate, endDate, nowDate) {
  const nowMs = nowDate.getTime();
  const startMs = startDate.getTime();
  const endMs = endDate.getTime();

  if (!isSameLocalDay(startDate, endDate)) {
    return 'Taking time and return time must be on the same day (before 7:45 PM).';
  }

  if (!isWithinOperatingWindow(startDate)) {
    return 'Tables and chairs cannot be booked or taken after 7:45 PM until 7:00 AM.';
  }

  if (!isValidReturnTime(endDate)) {
    return 'Return time must be between 7:00 AM and 7:45 PM.';
  }

  if (endMs <= startMs) {
    return 'Return time must be after the taking time.';
  }

  if (endMs - startMs < 15 * 60 * 1000) {
    return 'Minimum booking duration is 15 minutes.';
  }

  if (mode === 'ontime') {
    if (!isWithinOperatingWindow(nowDate)) {
      return 'Study furniture booking is closed right now (closed from 7:45 PM until 7:00 AM). You can pre-book for tomorrow starting 7:00 AM.';
    }
    if (startMs < nowMs - 10 * 60 * 1000) {
      return 'Taking time cannot be in the past.';
    }
    if (startMs > nowMs + 20 * 60 * 1000) {
      return 'On-time booking is for immediate use (within 20 minutes). Use Pre-Booking for later times.';
    }
    if (endMs <= nowMs) {
      return 'Return time must be in the future.';
    }
  } else if (mode === 'prebook') {
    const leadMs = startMs - nowMs;
    if (leadMs < LIMITS.PREBOOK_MIN_LEAD_MS - 60 * 1000) {
      return 'Pre-booking must be made at least 2 hours before the required time.';
    }
    if (leadMs > LIMITS.PREBOOK_MAX_LEAD_MS + 60 * 1000) {
      return 'Pre-booking can only be made up to 1 day (24 hours) in advance.';
    }
  } else {
    return 'Invalid booking mode.';
  }

  return null;
}

function validateStudentDetails(student) {
  if (!student || typeof student !== 'object') {
    return { error: 'Student details are required.' };
  }
  const studentId = normalizeStudentId(student.studentId);
  const name = String(student.name || '').trim();
  const phoneRaw = String(student.phone || '').trim();
  const phone = normalizePhone(phoneRaw);
  const department = String(student.department || '').trim();
  const year = String(student.year || '').trim();

  if (!studentId || studentId.length < 3) {
    return { error: 'Please enter a valid Student ID.' };
  }
  if (!name || name.length < 2) {
    return { error: 'Please enter the student full name.' };
  }
  if (phone.length !== 10) {
    return { error: 'Please enter a valid 10-digit phone number.' };
  }
  if (!DEPARTMENTS.includes(department)) {
    return { error: 'Please select a valid department.' };
  }
  if (!YEARS.includes(year)) {
    return { error: 'Please select a valid year.' };
  }

  return {
    student: { studentId, name, phone, department, year }
  };
}

function decorateBooking(booking, nowMs) {
  const unreturnedItems = booking.items.filter((it) => !it.returnedAtMs);
  const scannedItems = booking.items.filter((it) => Boolean(it.scannedAtMs));
  const isOverdue =
    (booking.status === 'active') &&
    unreturnedItems.length > 0 &&
    nowMs > booking.endMs;
  const overdueMinutes = isOverdue ? Math.max(1, Math.ceil((nowMs - booking.endMs) / 60000)) : 0;
  const remainingMs = booking.status === 'active' ? booking.endMs - nowMs : null;

  const canCheckIn =
    booking.status === 'prebooked' &&
    nowMs >= booking.startMs - LIMITS.CHECKIN_EARLY_MS &&
    nowMs <= booking.endMs &&
    isWithinOperatingWindow(new Date(nowMs));

  return {
    ...booking,
    isOverdue,
    overdueMinutes,
    remainingMs,
    unreturnedIds: unreturnedItems.map((it) => it.id),
    scannedCount: scannedItems.length,
    totalItemCount: booking.items.length,
    returnedCount: booking.items.length - unreturnedItems.length,
    canCheckIn
  };
}

function getLiveInventoryStatus(bookings, nowMs) {
  return INVENTORY.map((item) => {
    let status = 'available';
    let currentBooking = null;

    for (const b of bookings) {
      if (b.status === 'returned' || b.status === 'cancelled' || b.status === 'expired') continue;
      if (b.status === 'pending_scan' && b.expiresAtMs && nowMs > b.expiresAtMs) continue;

      const entry = b.items.find((it) => it.id === item.id);
      if (!entry || entry.returnedAtMs) continue;

      if (b.status === 'active') {
        status = nowMs > b.endMs ? 'overdue' : 'occupied';
        currentBooking = {
          id: b.id,
          code: b.code,
          status: b.status,
          endMs: b.endMs,
          studentName: b.student.name,
          studentId: b.student.studentId
        };
        break;
      }
      if (b.status === 'pending_scan') {
        status = 'awaiting_scan';
        currentBooking = {
          id: b.id,
          code: b.code,
          status: b.status,
          endMs: b.endMs,
          studentName: b.student.name,
          studentId: b.student.studentId
        };
      } else if (b.status === 'prebooked' && status === 'available') {
        if (nowMs >= b.startMs - 30 * 60 * 1000 && nowMs <= b.endMs) {
          status = 'reserved';
          currentBooking = {
            id: b.id,
            code: b.code,
            status: b.status,
            startMs: b.startMs,
            endMs: b.endMs,
            studentName: b.student.name,
            studentId: b.student.studentId
          };
        }
      }
    }

    return {
      ...item,
      status,
      currentBooking
    };
  });
}

module.exports = {
  INVENTORY,
  INVENTORY_MAP,
  DEPARTMENTS,
  YEARS,
  LIMITS,
  OPEN_MINUTES,
  CLOSE_MINUTES,
  formatDateKey,
  formatTimeHHMM,
  isWithinOperatingWindow,
  isValidReturnTime,
  parseLocalDateTime,
  normalizePhone,
  normalizeStudentId,
  parseQrPayload,
  expireStalePendingScans,
  getBlockedItemIds,
  getAvailability,
  getStudentUsage,
  validateOperatingWindowForBooking,
  validateStudentDetails,
  decorateBooking,
  getLiveInventoryStatus
};
