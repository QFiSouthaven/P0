#!/usr/bin/env node
'use strict';

// ── P0 Root Memory Hub — HTTP API ──
// Zero-dependency node:http server over the P0 memory store.
// Lives at E:\P0\ root so it resolves the hub regardless of where p1Oldcomp sits.
// Loopback only (127.0.0.1). Default port 4820, override with env PORT.

const http = require('http');
const fs = require('fs');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 4820;
const HUB_PATH = path.join(__dirname, 'memory.json');
const MAX_BODY = 1024 * 1024; // 1 MB

// ── helpers ──

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

// Atomic write: tmp file in the same directory, then rename over the target.
function writeJsonAtomic(file, data) {
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

// Serialize all writes so concurrent requests can't interleave read-modify-write.
let writeChain = Promise.resolve();
function withWriteLock(fn) {
  const run = writeChain.then(fn, fn);
  // keep the chain alive even if fn rejects
  writeChain = run.catch(() => {});
  return run;
}

function touchHub() {
  // Update hub "updated" field after any project write. Caller holds the lock.
  try {
    const hub = readJson(HUB_PATH);
    hub.updated = new Date().toISOString();
    writeJsonAtomic(HUB_PATH, hub);
  } catch { /* hub unreadable — skip */ }
}

function projectMemoryPath(hub, name) {
  const reg = hub.projects && hub.projects[name];
  if (!reg || !reg.memoryPath) return null;
  return reg.memoryPath;
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function parseJsonBody(raw) {
  if (!raw || !raw.trim()) {
    return { error: 'empty body; expected JSON object' };
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return { error: 'invalid JSON body' };
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { error: 'body must be a JSON object' };
  }
  return { body };
}

function loadProjectMemory(name) {
  // Caller holds the lock. Returns { hub, mem, memPath } or throws {statusCode}.
  const hub = readJson(HUB_PATH);
  const memPath = projectMemoryPath(hub, name);
  if (!memPath) {
    throw Object.assign(new Error('unknown project: ' + name), { statusCode: 404 });
  }
  if (!fs.existsSync(memPath)) {
    throw Object.assign(new Error('project memory file not found: ' + memPath), { statusCode: 404 });
  }
  return { hub, mem: readJson(memPath), memPath };
}

// ── route handlers ──

function handleHealth(res) {
  const hub = readJson(HUB_PATH);
  const projects = Object.entries(hub.projects || {}).map(([id, reg]) => ({
    id,
    path: reg.path,
    memoryPath: reg.memoryPath,
    status: reg.status,
    lastSync: reg.lastSync,
    agentCount: reg.agentCount
  }));
  sendJson(res, 200, { ok: true, hub: hub.id || 'P0', projects });
}

function handleGetHub(res) {
  sendJson(res, 200, readJson(HUB_PATH));
}

function handleGetProject(res, name) {
  const { mem } = loadProjectMemory(name);
  sendJson(res, 200, mem);
}

function handlePostIssue(name, body) {
  return withWriteLock(() => {
    const issue = body.issue;
    if (typeof issue !== 'object' || issue === null || Array.isArray(issue)) {
      throw Object.assign(new Error('body.issue must be an object'), { statusCode: 400 });
    }
    const { mem, memPath } = loadProjectMemory(name);
    mem.issues = mem.issues || [];
    issue.id = mem.issues.length + 1;
    if (issue.status === undefined) issue.status = 'open';
    issue.foundAt = new Date().toISOString();
    mem.issues.push(issue);
    mem.updated = new Date().toISOString();
    writeJsonAtomic(memPath, mem);
    touchHub();
    return { ok: true, issue };
  });
}

function handlePostLog(name, body) {
  return withWriteLock(() => {
    const entry = body.entry;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw Object.assign(new Error('body.entry must be an object'), { statusCode: 400 });
    }
    const { mem, memPath } = loadProjectMemory(name);
    mem.agents = mem.agents || [];
    entry.id = mem.agents.length + 1;
    entry.timestamp = new Date().toISOString();
    mem.agents.push(entry);
    mem.updated = new Date().toISOString();
    writeJsonAtomic(memPath, mem);

    // Append to ledger.jsonl only if the ledger already exists (same dir as memory.json).
    const ledgerPath = path.join(path.dirname(memPath), 'ledger.jsonl');
    let ledgerRecord = null;
    if (fs.existsSync(ledgerPath)) {
      let count = 0;
      try {
        const raw = fs.readFileSync(ledgerPath, 'utf-8');
        count = raw.trim().split('\n').filter(Boolean).length;
      } catch { /* treat as empty */ }
      ledgerRecord = { id: count + 1, timestamp: entry.timestamp, ...entry };
      fs.appendFileSync(ledgerPath, JSON.stringify(ledgerRecord) + '\n');
    }

    touchHub();
    return { ok: true, entry, ledger: ledgerRecord };
  });
}

function handlePostSnapshot(name, body) {
  return withWriteLock(() => {
    const snap = body.snapshot;
    if (typeof snap !== 'object' || snap === null || Array.isArray(snap)) {
      throw Object.assign(new Error('body.snapshot must be an object'), { statusCode: 400 });
    }
    const { mem, memPath } = loadProjectMemory(name);
    mem.snapshots = mem.snapshots || [];
    const snapshot = { id: mem.snapshots.length + 1, timestamp: new Date().toISOString(), ...snap };
    mem.snapshots.push(snapshot);
    if (snapshot.checksums && typeof snapshot.checksums === 'object') {
      mem.checksums = snapshot.checksums; // mirrors manager.addSnapshot
    }
    mem.updated = new Date().toISOString();
    writeJsonAtomic(memPath, mem);
    touchHub();
    return { ok: true, snapshot };
  });
}

function handleRemember(body) {
  return withWriteLock(() => {
    const text = body.text;
    if (typeof text !== 'string' || !text.trim()) {
      throw Object.assign(new Error('body.text must be a non-empty string'), { statusCode: 400 });
    }
    const hub = readJson(HUB_PATH);
    hub.activityLog = hub.activityLog || [];
    const entry = {
      timestamp: new Date().toISOString(),
      project: 'api',
      action: 'remember',
      text
    };
    hub.activityLog.push(entry);
    hub.updated = entry.timestamp;
    writeJsonAtomic(HUB_PATH, hub);
    return { ok: true, entry };
  });
}

// ── router ──

const PROJECT_NAME_RE = /^[A-Za-z0-9_-]+$/;

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  } catch {
    return sendJson(res, 400, { error: 'bad URL' });
  }
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const method = req.method;

  try {
    // GET /health
    if (method === 'GET' && parts.length === 1 && parts[0] === 'health') {
      return handleHealth(res);
    }
    // GET /memory
    if (method === 'GET' && parts.length === 1 && parts[0] === 'memory') {
      return handleGetHub(res);
    }
    // /memory/:project/...
    if (parts.length >= 2 && parts[0] === 'memory') {
      const name = parts[1];
      if (!PROJECT_NAME_RE.test(name)) {
        return sendJson(res, 400, { error: 'invalid project name' });
      }
      const sub = parts[2];
      if (method === 'GET' && !sub) {
        return handleGetProject(res, name);
      }
      if (method === 'POST' && sub) {
        const { body, error } = parseJsonBody(await readBody(req));
        if (error) return sendJson(res, 400, { error });
        if (sub === 'issues') return sendJson(res, 201, await handlePostIssue(name, body));
        if (sub === 'log') return sendJson(res, 201, await handlePostLog(name, body));
        if (sub === 'snapshot') return sendJson(res, 201, await handlePostSnapshot(name, body));
        return sendJson(res, 404, { error: 'unknown sub-resource: ' + sub });
      }
    }
    // POST /remember
    if (method === 'POST' && parts.length === 1 && parts[0] === 'remember') {
      const { body, error } = parseJsonBody(await readBody(req));
      if (error) return sendJson(res, 400, { error });
      return sendJson(res, 201, await handleRemember(body));
    }

    sendJson(res, 404, { error: 'not found', routes: [
      'GET  /health',
      'GET  /memory',
      'GET  /memory/:project',
      'POST /memory/:project/issues   {issue}',
      'POST /memory/:project/log      {entry}',
      'POST /memory/:project/snapshot {snapshot}',
      'POST /remember                 {text}'
    ] });
  } catch (err) {
    const code = err.statusCode || 500;
    sendJson(res, code, { error: err.message || String(err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`P0 memory-api listening on http://${HOST}:${PORT}`);
  console.log(`hub: ${HUB_PATH}`);
});
