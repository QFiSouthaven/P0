const fs = require('fs');
const path = require('path');

// ── Change Ledger ──
// Append-only log of every mutation and agent action.
// Each entry is a timestamped fact about what happened.
// This is the "A" in the diagram — the red timeline.

const LEDGER_PATH = path.join(__dirname, '..', '..', '..', 'synthesis-ledger.jsonl');

function loadLedger() {
  try {
    const raw = fs.readFileSync(LEDGER_PATH, 'utf-8');
    return raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch {
    return [];
  }
}

function appendEntry(entry) {
  const log = loadLedger();
  const record = {
    id: log.length + 1,
    timestamp: new Date().toISOString(),
    ...entry
  };
  fs.appendFileSync(LEDGER_PATH, JSON.stringify(record) + '\n');
  return record;
}

function getEntriesSince(id) {
  const log = loadLedger();
  return log.filter(e => e.id > id);
}

function getEntriesByType(type) {
  const log = loadLedger();
  return log.filter(e => e.type === type);
}

function summarize() {
  const log = loadLedger();
  if (log.length === 0) return null;

  const byType = {};
  for (const entry of log) {
    byType[entry.type] = (byType[entry.type] || 0) + 1;
  }

  return {
    total_entries: log.length,
    first_seen: log[0].timestamp,
    last_activity: log[log.length - 1].timestamp,
    events_by_type: byType
  };
}

module.exports = { loadLedger, appendEntry, getEntriesSince, getEntriesByType, summarize };
