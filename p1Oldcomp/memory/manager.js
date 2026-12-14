const fs = require('fs');
const path = require('path');

// ── Memory Manager ──
// Each project has a Container → Memory pair.
// This module reads/writes the memory file and the ledger.
// Every agent action is logged to both.

const MEMORY_PATH = path.join(__dirname, 'memory.json');
const LEDGER_PATH = path.join(__dirname, 'ledger.jsonl');
const HUB_PATH = path.join(__dirname, '..', '..', 'memory.json');
const PROJECT_ROOT = path.join(__dirname, '..', '..');

function loadMemory() {
  try {
    return JSON.parse(fs.readFileSync(MEMORY_PATH, 'utf-8'));
  } catch {
    return null;
  }
}

function saveMemory(mem) {
  mem.updated = new Date().toISOString();
  fs.writeFileSync(MEMORY_PATH, JSON.stringify(mem, null, 2));
  syncHub(mem);
}

function loadLedger() {
  try {
    const raw = fs.readFileSync(LEDGER_PATH, 'utf-8');
    return raw.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  } catch {
    return [];
  }
}

function appendToLedger(entry) {
  const log = loadLedger();
  const record = { id: log.length + 1, timestamp: new Date().toISOString(), ...entry };
  fs.appendFileSync(LEDGER_PATH, JSON.stringify(record) + '\n');
  return record;
}

function syncHub(projectMem) {
  try {
    const hub = JSON.parse(fs.readFileSync(HUB_PATH, 'utf-8'));
    if (hub.projects[projectMem.id]) {
      hub.projects[projectMem.id].status = projectMem.status;
      hub.projects[projectMem.id].lastSync = new Date().toISOString();
      hub.updated = new Date().toISOString();
      fs.writeFileSync(HUB_PATH, JSON.stringify(hub, null, 2));
    }
  } catch { /* hub doesn't exist yet, that's fine */ }
}

function addIssue(issue) {
  const mem = loadMemory();
  if (!mem) return null;
  issue.id = (mem.issues || []).length + 1;
  issue.status = 'open';
  issue.foundAt = new Date().toISOString();
  mem.issues = mem.issues || [];
  mem.issues.push(issue);
  saveMemory(mem);
  appendToLedger({ type: 'issue_found', issueId: issue.id, severity: issue.severity });
  return issue;
}

function updateIssue(id, updates) {
  const mem = loadMemory();
  if (!mem || !mem.issues) return null;
  const issue = mem.issues.find(i => i.id === id);
  if (!issue) return null;
  Object.assign(issue, updates);
  issue.updatedAt = new Date().toISOString();
  saveMemory(mem);
  appendToLedger({ type: 'issue_updated', issueId: id, status: issue.status });
  return issue;
}

function addAgentLog(entry) {
  const mem = loadMemory();
  if (!mem) return null;
  entry.id = (mem.agents || []).length + 1;
  entry.timestamp = new Date().toISOString();
  mem.agents = mem.agents || [];
  mem.agents.push(entry);
  saveMemory(mem);
  appendToLedger({ type: 'agent_invoked', agentId: entry.id, agent: entry.agent });
  return entry;
}

function addSnapshot(checksums) {
  const mem = loadMemory();
  if (!mem) return null;
  mem.checksums = checksums || {};
  const snapshot = {
    id: (mem.snapshots || []).length + 1,
    timestamp: new Date().toISOString(),
    checksums: checksums || {}
  };
  mem.snapshots = mem.snapshots || [];
  mem.snapshots.push(snapshot);
  saveMemory(mem);
  appendToLedger({ type: 'snapshot', snapshotId: snapshot.id });
  return snapshot;
}

// ── Auto-init: spawn memory for a new project ──

function initProject(projectName, projectPath) {
  const memDir = path.join(PROJECT_ROOT, projectName, 'memory');

  // Already has memory — skip
  if (fs.existsSync(path.join(memDir, 'memory.json'))) {
    return loadMemory();
  }

  // Create memory structure
  fs.mkdirSync(memDir, { recursive: true });

  const mem = {
    id: projectName,
    name: projectName,
    status: 'start',
    created: new Date().toISOString(),
    updated: new Date().toISOString(),
    blueprint: { layers: [], conventions: {}, rules: null },
    issues: [],
    agents: [],
    snapshots: [],
    checksums: {},
    dependencies: { graph: {}, circularDeps: [], lastAnalysis: null }
  };

  fs.writeFileSync(path.join(memDir, 'memory.json'), JSON.stringify(mem, null, 2));
  fs.writeFileSync(path.join(memDir, 'ledger.jsonl'), '');

  // Register in hub
  try {
    const hub = JSON.parse(fs.readFileSync(HUB_PATH, 'utf-8'));
    hub.projects[projectName] = {
      path: projectPath,
      memoryPath: path.join(memDir, 'memory.json'),
      status: 'start',
      lastSync: new Date().toISOString(),
      agentCount: 0,
      autoInitialized: true
    };
    hub.updated = new Date().toISOString();
    fs.writeFileSync(HUB_PATH, JSON.stringify(hub, null, 2));

    // Log to hub activity
    if (!hub.activityLog) hub.activityLog = [];
    hub.activityLog.push({
      timestamp: new Date().toISOString(),
      project: projectName,
      action: 'auto_init',
      path: projectPath
    });
    fs.writeFileSync(HUB_PATH, JSON.stringify(hub, null, 2));
  } catch { /* hub doesn't exist — that's ok */ }

  return mem;
}

// ── Scan P0 for projects missing memory ──

function scanForNewProjects() {
  const p0Path = path.join(__dirname, '..', '..');
  if (!fs.existsSync(p0Path)) return [];

  try {
    const hub = JSON.parse(fs.readFileSync(HUB_PATH, 'utf-8'));
  } catch {
    return []; // no hub yet
  }

  const entries = fs.readdirSync(p0Path, { withFileTypes: true });
  const newProjects = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const memDir = path.join(p0Path, entry.name, 'memory');
    const memFile = path.join(memDir, 'memory.json');

    // Skip if memory already exists
    if (fs.existsSync(memFile)) continue;

    newProjects.push({ name: entry.name, path: path.join(p0Path, entry.name) });
  }

  return newProjects;
}

module.exports = { loadMemory, saveMemory, loadLedger, appendToLedger, addIssue, updateIssue, addAgentLog, addSnapshot, initProject, scanForNewProjects, HUB_PATH };
