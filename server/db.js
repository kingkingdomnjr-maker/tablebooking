const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

const DEFAULT_STORE = {
  bookings: [],
  settings: {
    timeOffsetMs: 0
  }
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadStore() {
  ensureDataDir();
  if (!fs.existsSync(STORE_PATH)) {
    saveStore(DEFAULT_STORE);
    return structuredClone(DEFAULT_STORE);
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      bookings: Array.isArray(parsed.bookings) ? parsed.bookings : [],
      settings: {
        timeOffsetMs: Number(parsed?.settings?.timeOffsetMs || 0)
      }
    };
  } catch (err) {
    console.error('Failed to read store.json, starting with backup reset:', err.message);
    const backupPath = path.join(DATA_DIR, `store.corrupt.${Date.now()}.json`);
    try {
      fs.copyFileSync(STORE_PATH, backupPath);
    } catch {
      // ignore backup error
    }
    saveStore(DEFAULT_STORE);
    return structuredClone(DEFAULT_STORE);
  }
}

function saveStore(store) {
  ensureDataDir();
  const tempPath = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tempPath, STORE_PATH);
}

module.exports = {
  loadStore,
  saveStore,
  STORE_PATH
};
