const { scanForNewProjects, initProject } = require('./manager');

// ── Auto-init for new projects ──
// Scans P0 root for folders that don't have memory yet.
// Creates the full Container → Memory pair for each.
// Run: node E:/P0/p1Oldcomp/memory/init.js

const newProjects = scanForNewProjects();

if (newProjects.length === 0) {
  console.log('No new projects found. All existing projects already have memory.');
  process.exit(0);
}

console.log(`Found ${newProjects.length} new project(s) without memory:\n`);

for (const proj of newProjects) {
  const mem = initProject(proj.name, proj.path);
  console.log(`  ✓ ${proj.name} → memory initialized (status: ${mem.status})`);
}

console.log('\nDone. Each project now has its own Container → Memory pair.');
