const assert = require('node:assert/strict');
const {
  INVENTORY,
  parseQrPayload,
  parseLocalDateTime,
  isWithinOperatingWindow,
  validateOperatingWindowForBooking,
  getAvailability,
  getStudentUsage,
  validateStudentDetails,
  decorateBooking
} = require('../server/logic');

// 1. Inventory check
assert.equal(INVENTORY.filter((i) => i.type === 'table').length, 3, 'Should have 3 tables');
assert.equal(INVENTORY.filter((i) => i.type === 'chair').length, 6, 'Should have 6 chairs');

// 2. QR payload parsing
assert.equal(parseQrPayload('STUDYSEAT:TABLE:T1')?.id, 'T1');
assert.equal(parseQrPayload('STUDYSEAT:CHAIR:C6')?.id, 'C6');
assert.equal(parseQrPayload('t2')?.id, 'T2');
assert.equal(parseQrPayload('https://campus.local/?qr=C4')?.id, 'C4');
assert.equal(parseQrPayload('STUDYSEAT:TABLE:T9'), null);
assert.equal(parseQrPayload('RANDOM'), null);

// 3. Operating hours: closed 7:45 PM to 7:00 AM
assert.equal(isWithinOperatingWindow(parseLocalDateTime('2026-12-26', '06:59')), false);
assert.equal(isWithinOperatingWindow(parseLocalDateTime('2026-12-26', '07:00')), true);
assert.equal(isWithinOperatingWindow(parseLocalDateTime('2026-12-26', '19:44')), true);
assert.equal(isWithinOperatingWindow(parseLocalDateTime('2026-12-26', '19:45')), false);
assert.equal(isWithinOperatingWindow(parseLocalDateTime('2026-12-26', '21:00')), false);

// 4. On-time booking validation
const openNow = parseLocalDateTime('2026-12-26', '10:00');
const closedNow = parseLocalDateTime('2026-12-26', '20:00');
assert.equal(
  validateOperatingWindowForBooking(
    'ontime',
    parseLocalDateTime('2026-12-26', '10:00'),
    parseLocalDateTime('2026-12-26', '12:00'),
    openNow
  ),
  null
);
assert.ok(
  validateOperatingWindowForBooking(
    'ontime',
    parseLocalDateTime('2026-12-26', '20:00'),
    parseLocalDateTime('2026-12-26', '21:00'),
    closedNow
  ),
  'Should block after 7:45 PM'
);
assert.ok(
  validateOperatingWindowForBooking(
    'ontime',
    parseLocalDateTime('2026-12-26', '18:00'),
    parseLocalDateTime('2026-12-26', '19:46'),
    parseLocalDateTime('2026-12-26', '18:00')
  ),
  'Return time cannot pass 7:45 PM'
);

// 5. Pre-booking lead window (2h to 24h)
assert.ok(
  validateOperatingWindowForBooking(
    'prebook',
    parseLocalDateTime('2026-12-26', '11:30'),
    parseLocalDateTime('2026-12-26', '13:00'),
    openNow
  ),
  'Should reject pre-booking less than 2 hours ahead'
);
assert.equal(
  validateOperatingWindowForBooking(
    'prebook',
    parseLocalDateTime('2026-12-26', '12:30'),
    parseLocalDateTime('2026-12-26', '14:00'),
    openNow
  ),
  null,
  'Should allow pre-booking 2.5 hours ahead'
);
assert.ok(
  validateOperatingWindowForBooking(
    'prebook',
    parseLocalDateTime('2026-12-27', '11:00'),
    parseLocalDateTime('2026-12-27', '13:00'),
    openNow
  ),
  'Should reject pre-booking more than 24 hours ahead'
);

// 6. Availability & overdue blocking
const activeBooking = {
  id: 'b1',
  code: 'SS-12345',
  status: 'active',
  student: { studentId: 'IT202601', name: 'Aarav', phone: '9876543210', department: 'B.Tech IT', year: '2nd Year' },
  items: [
    { id: 'T1', type: 'table', scannedAtMs: openNow.getTime(), returnedAtMs: null },
    { id: 'C1', type: 'chair', scannedAtMs: openNow.getTime(), returnedAtMs: null },
    { id: 'C2', type: 'chair', scannedAtMs: openNow.getTime(), returnedAtMs: openNow.getTime() + 1000 }
  ],
  startMs: parseLocalDateTime('2026-12-26', '09:00').getTime(),
  endMs: parseLocalDateTime('2026-12-26', '09:45').getTime() // Already overdue at 10:00
};
const av = getAvailability([activeBooking], openNow.getTime(), parseLocalDateTime('2026-12-26', '11:00').getTime(), openNow.getTime());
assert.equal(av.tableCount, 2, 'Overdue unreturned T1 must remain blocked');
assert.equal(av.chairCount, 5, 'Returned C2 should be available again, unreturned C1 blocked');

const dec = decorateBooking(activeBooking, openNow.getTime());
assert.equal(dec.isOverdue, true);
assert.equal(dec.overdueMinutes, 15);
assert.deepEqual(dec.unreturnedIds, ['T1', 'C1']);

// 7. Student limit check
const usage = getStudentUsage([activeBooking], 'it202601', '9876543210', openNow.getTime(), openNow.getTime() + 3600000, openNow.getTime());
assert.equal(usage.tables, 1);
assert.equal(usage.chairs, 1);

// 8. Student validation
assert.ok(validateStudentDetails({ studentId: 'CS01', name: 'Diya', phone: '9123456789', department: 'CSE A', year: '3rd Year' }).student);
assert.ok(validateStudentDetails({ studentId: 'CS01', name: 'Diya', phone: '123', department: 'CSE A', year: '3rd Year' }).error);
assert.ok(validateStudentDetails({ studentId: 'CS01', name: 'Diya', phone: '9123456789', department: 'Mechanical', year: '3rd Year' }).error);

console.log('All logic tests passed!');
