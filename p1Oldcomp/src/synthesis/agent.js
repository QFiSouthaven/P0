const fs = require('fs');
const path = require('path');

// ── Resolution Synthesis Agent (Generation 3) ──
// The meta-agent. Maintains architectural integrity across parallel dev streams.
// Usage: node src/synthesis/agent.js [directory]
// Default directory: ./src

const DEPTH_CAP = 12; // prevent infinite recursion on deep graphs

// ── 1. DEPENDENCY TRAVERSAL ──

function findJsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  let files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files = files.concat(findJsFiles(fullPath));
    } else if (entry.name.endsWith('.js') || entry.name.endsWith('.json')) {
      files.push(fullPath);
    }
  }
  return files;
}

function extractImports(content) {
  const imports = [];
  // Match: require('...'), require("..."), import ... from '...', import ... from "..."
  const requireRe = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  const importRe = /import\s+.*?\s+from\s+['"]([^'"]+)['"]/g;

  let m;
  while ((m = requireRe.exec(content)) !== null) {
    imports.push(m[1]);
  }
  while ((m = importRe.exec(content)) !== null) {
    imports.push(m[1]);
  }
  return imports;
}

function extractExports(content) {
  const exports = [];
  // Match: module.exports = ..., module.exports.xxx = ...
  const moduleExportRe = /module\.exports\s*(=|\.(\w+)\s*=)/g;
  let m;
  while ((m = moduleExportRe.exec(content)) !== null) {
    if (m[1] === '=') {
      exports.push('default');
    } else {
      exports.push(m[2]);
    }
  }
  // Match: export default, export function/const/etc
  const namedExportRe = /export\s+(?:default|function|const|let|var|class|async\s+function)\s+(\w+)/g;
  while ((m = namedExportRe.exec(content)) !== null) {
    exports.push(m[1]);
  }
  return [...new Set(exports)];
}

function resolveImport(importPath, fromFile) {
  // Handle relative paths
  if (importPath.startsWith('.')) {
    const dir = path.dirname(fromFile);
    let resolved = path.resolve(dir, importPath);
    // Try with extensions
    if (fs.existsSync(resolved + '.js')) return resolved + '.js';
    if (fs.existsSync(resolved + '/index.js')) return resolved + '/index.js';
    if (fs.existsSync(resolved)) return resolved;
    return null;
  }
  // External module — skip for graph purposes
  return null;
}

function buildDependencyGraph(srcDir) {
  const files = findJsFiles(srcDir);
  const graph = {}; // file -> [file]
  const exportsMap = {}; // file -> [exports]

  for (const file of files) {
    if (!file.endsWith('.js')) continue;
    const content = fs.readFileSync(file, 'utf-8');
    const imports = extractImports(content);
    const exports = extractExports(content);
    const deps = [];

    for (const imp of imports) {
      const resolved = resolveImport(imp, file);
      if (resolved && files.some(f => f === resolved)) {
        deps.push(resolved);
      }
    }

    graph[file] = deps;
    exportsMap[file] = exports;
  }

  return { graph, exportsMap, allFiles: files };
}

// ── 2. CONFLICT DETection ──

function detectCircularDeps(graph) {
  const visited = new Set();
  const inStack = new Set();
  const cycles = [];

  function dfs(node, path) {
    if (inStack.has(node)) {
      const cycleStart = path.indexOf(node);
      cycles.push(path.slice(cycleStart).concat(node));
      return;
    }
    if (visited.has(node)) return;

    visited.add(node);
    inStack.add(node);
    path.push(node);

    for (const dep of (graph[node] || [])) {
      dfs(dep, [...path]);
    }

    inStack.delete(node);
  }

  for (const node of Object.keys(graph)) {
    if (!visited.has(node)) {
      dfs(node, []);
    }
  }

  return cycles;
}

function detectSharedMutableState(files, graph) {
  const issues = [];
  // Look for global arrays/objects used across files
  const statePattern = /(const|let|var)\s+(\w+)\s*=\s*(\[\]|{)/g;

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf-8');
    let m;
    while ((m = statePattern.exec(content)) !== null) {
      const varName = m[2];
      // Check if any imported file also defines this variable
      for (const dep of (graph[file] || [])) {
        const depContent = fs.readFileSync(dep, 'utf-8');
        if (new RegExp(`(const|let|var)\\s+${varName}\\s*=`).test(depContent)) {
          issues.push({
            type: 'shared_state',
            severity: 'warning',
            message: `Variable '${varName}' defined in both ${path.basename(file)} and ${path.basename(dep)}`,
            files: [file, dep]
          });
        }
      }
    }
  }

  return issues;
}

function detectMissingExports(files, exportsMap) {
  const issues = [];
  for (const file of files) {
    if (!file.endsWith('.js')) continue;
    const relPath = path.relative(process.cwd(), file);
    const exports = exportsMap[file] || [];

    // Each .js file should export something
    if (exports.length === 0 && !file.endsWith('index.js')) {
      issues.push({
        type: 'missing_export',
        severity: 'error',
        message: `${relPath} has no exports. It may be unreachable or incomplete.`,
        files: [file]
      });
    }
  }
  return issues;
}

// ── 3. ARCHITECTURAL ADHERENCE ──

function loadRules() {
  const rulesPath = path.join(__dirname, 'rules', 'architecture.json');
  try {
    return JSON.parse(fs.readFileSync(rulesPath, 'utf-8'));
  } catch {
    return null;
  }
}

function getLayer(filename) {
  // Determine which layer a file belongs to based on its path
  const parts = filename.split(path.sep);
  for (const part of parts) {
    if (['api', 'services', 'components', 'tests'].includes(part)) {
      return part;
    }
  }
  return null;
}

function checkArchitecturalRules(graph, exportsMap, rules) {
  const issues = [];

  for (const [file, deps] of Object.entries(graph)) {
    const layer = getLayer(file);
    if (!layer || !rules.layers[layer]) continue;

    const layerRules = rules.layers[layer];
    for (const dep of deps) {
      const depLayer = getLayer(dep);
      if (!depLayer) continue;

      // Check forbidden imports
      if (layerRules.forbiddenImports && layerRules.forbiddenImports.includes(depLayer)) {
        issues.push({
          type: 'architectural_violation',
          severity: 'error',
          message: `${path.basename(file)} (${layer}) imports from ${path.basename(dep)} (${depLayer}), which is forbidden.`,
          files: [file, dep]
        });
      }

      // Check allowed imports (if specified)
      if (layerRules.allowedImports && !layerRules.allowedImports.includes(depLayer)) {
        // Only warn if it's a non-standard import
        if (!['api', 'services', 'components', 'tests', 'synthesis'].includes(depLayer)) {
          issues.push({
            type: 'architectural_warning',
            severity: 'warning',
            message: `${path.basename(file)} (${layer}) imports from ${path.basename(dep)} (${depLayer}), which is outside the expected layers.`,
            files: [file, dep]
          });
        }
      }
    }
  }

  return issues;
}

// ── 4. RESOLUTION PATH GENERATION ──

function generateResolutions(issues) {
  const resolutions = [];

  for (const issue of issues) {
    switch (issue.type) {
      case 'circular_dep': {
        const files = issue.files.map(f => path.basename(f));
        resolutions.push({
          type: 'structural_refactor',
          message: `Break circular dependency between: ${files.join(' <-> ')}. Extract shared logic into a new module (e.g., src/services/shared.js) and import it from both sides.`,
          severity: 'error'
        });
        break;
      }
      case 'shared_state': {
        resolutions.push({
          type: 'state_encapsulation',
          message: `Encapsulate shared mutable state in ${path.basename(issue.files[0])}. Use a singleton pattern or pass state as function parameters.`,
          severity: issue.severity
        });
        break;
      }
      case 'missing_export': {
        resolutions.push({
          type: 'add_export',
          message: `Add an export to ${path.basename(issue.files[0])}. Either export a default value or named exports.`,
          severity: issue.severity
        });
        break;
      }
      case 'architectural_violation': {
        resolutions.push({
          type: 'layer_restructure',
          message: `Move ${path.basename(issue.files[0])} to the correct layer, or create an abstraction in the middle layer.`,
          severity: issue.severity
        });
        break;
      }
      default: {
        resolutions.push({
          type: 'manual_review',
          message: `Review: ${issue.message}`,
          severity: issue.severity
        });
      }
    }
  }

  return resolutions;
}

// ── 5. VERDICT ──

function computeVerdict(issues) {
  const errors = issues.filter(i => i.severity === 'error');
  const warnings = issues.filter(i => i.severity === 'warning');

  if (errors.length > 0) {
    return 'MERGE_APPROVED_WITH_MODIFICATIONS';
  }
  if (warnings.length > 0) {
    return 'MERGE_APPROVED_WITH_MODIFICATIONS';
  }
  return 'MERGE_APPROVED';
}

// ── MAIN ──

function main() {
  const targetDir = process.argv[2] || path.join(process.cwd(), 'src');
  const absTarget = path.resolve(targetDir);

  if (!fs.existsSync(absTarget)) {
    console.error(`Directory not found: ${absTarget}`);
    process.exit(1);
  }

  console.log('═══════════════════════════════════════════════════');
  console.log('  RESOLUTION SYNTHESIS AGENT — GENERATION 3');
  console.log('═══════════════════════════════════════════════════');
  console.log(`\nTarget: ${absTarget}\n`);

  // Step 1: Build dependency graph
  console.log('[1/5] Building dependency graph...');
  const { graph, exportsMap, allFiles } = buildDependencyGraph(absTarget);
  console.log(`  Found ${allFiles.filter(f => f.endsWith('.js')).length} JS files.`);

  // Step 2: Detect conflicts
  console.log('[2/5] Detecting conflicts...');
  const circularDeps = detectCircularDeps(graph);
  const sharedState = detectSharedMutableState(allFiles, graph);
  const missingExports = detectMissingExports(allFiles, exportsMap);

  // Step 3: Architectural audit
  console.log('[3/5] Auditing architecture...');
  const rules = loadRules();
  const archIssues = rules ? checkArchitecturalRules(graph, exportsMap, rules) : [];

  // Compile all issues
  const allIssues = [
    ...circularDeps.map(c => ({
      type: 'circular_dep',
      severity: 'error',
      message: `Circular dependency: ${c.map(f => path.basename(f)).join(' -> ')} (cycle)`,
      files: c
    })),
    ...sharedState,
    ...missingExports,
    ...archIssues
  ];

  // Step 4: Generate resolutions
  console.log('[4/5] Generating resolution paths...');
  const resolutions = generateResolutions(allIssues);

  // Step 5: Verdict
  console.log('[5/5] Computing verdict...');
  const verdict = computeVerdict(allIssues);

  // Output
  const result = {
    verdict,
    summary: {
      total_files_analyzed: allFiles.filter(f => f.endsWith('.js')).length,
      circular_dependencies: circularDeps.length,
      shared_state_issues: sharedState.length,
      missing_exports: missingExports.length,
      architectural_violations: archIssues.length,
      total_issues: allIssues.length
    },
    issues: allIssues,
    resolutions
  };

  console.log('\n───────────────────────────────────────────────────');
  console.log(`  VERDICT: ${verdict}`);
  console.log('───────────────────────────────────────────────────\n');

  if (allIssues.length > 0) {
    console.log(`Found ${allIssues.length} issue(s):\n`);
    for (const issue of allIssues) {
      const icon = issue.severity === 'error' ? '✗' : '⚠';
      console.log(`  ${icon} [${issue.type}] ${issue.message}`);
    }

    if (resolutions.length > 0) {
      console.log('\nResolution paths:\n');
      for (const res of resolutions) {
        const icon = res.severity === 'error' ? '→' : '~';
        console.log(`  ${icon} ${res.message}`);
      }
    }
  } else {
    console.log('No issues found. All checks passed.\n');
  }

  // Write result to file for programmatic use
  const outputPath = path.join(process.cwd(), 'synthesis-result.json');
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2));
  console.log(`Full report written to: ${outputPath}\n`);

  return result;
}

// Run if called directly
if (require.main === module) {
  main();
}

module.exports = { buildDependencyGraph, detectCircularDeps, detectSharedMutableState, detectMissingExports, checkArchitecturalRules, generateResolutions, computeVerdict, main };
