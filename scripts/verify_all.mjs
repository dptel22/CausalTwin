#!/usr/bin/env node
/**
 * CausalTwin v4.0 — Master Automated Verification Harness
 *
 * Runs Gates 1–6 offline (and Gate 7 against http://localhost:3000 with `--live`)
 * and prints a deterministic per-subsystem pass/fail scorecard.
 *
 * Usage:
 *   node scripts/verify_all.mjs          # Offline full verification (Gates 1-6)
 *   node scripts/verify_all.mjs --live   # Offline + live HTTP/SSE checks (Gates 1-7)
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RUN_LIVE = process.argv.includes('--live');
const LIVE_BASE = process.env.VERIFY_BASE_URL || 'http://localhost:3000';

const results = [];

function runShell(cmd) {
  return execSync(cmd, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function record(gate, passed, summary, details = []) {
  results.push({ gate, passed, summary, details });
  const icon = passed ? 'PASS' : 'FAIL';
  console.log(`\n[${icon}] ${gate} — ${summary}`);
  for (const d of details) {
    console.log(`       ${d}`);
  }
}

function findPythonExecutable() {
  const candidates = [
    path.join(ROOT, '.venv', 'Scripts', 'python.exe'),
    path.join(ROOT, '.venv', 'bin', 'python'),
    'python3',
    'python',
  ];
  for (const cand of candidates) {
    if (cand.includes(path.sep)) {
      if (fs.existsSync(cand)) return `"${cand}"`;
      continue;
    }
    try {
      execSync(`${cand} --version`, { cwd: ROOT, stdio: 'ignore' });
      return cand;
    } catch {
      // try next candidate
    }
  }
  return 'python3';
}

function localBin(name) {
  const ext = process.platform === 'win32' ? '.cmd' : '';
  const binPath = path.join(ROOT, 'node_modules', '.bin', `${name}${ext}`);
  if (fs.existsSync(binPath)) return `"${binPath}"`;
  return `npx --no-install ${name}`;
}

function gate1PythonParity() {
  try {
    const py = findPythonExecutable();
    const out = runShell(`${py} scripts/verify_python_parity.py`);
    const lines = out.trim().split('\n').filter(Boolean);
    record('Gate 1: Python Static & Contract Parity', true, lines[0] || 'Passed', lines.slice(1));
  } catch (err) {
    const out = `${err.stdout || ''}\n${err.stderr || ''}`.trim().split('\n').filter(Boolean);
    record('Gate 1: Python Static & Contract Parity', false, 'Python parity check failed', out);
  }
}

function walkFiles(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__pycache__') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, exts));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function gate2CssSecurityAndCopyHygiene() {
  const issues = [];

  // 2A. Undefined CSS custom properties across frontend/src/styles/*.css
  const stylesDir = path.join(ROOT, 'frontend', 'src', 'styles');
  const styleFiles = walkFiles(stylesDir, ['.css']);
  const definedVars = new Set();
  for (const sf of styleFiles) {
    const txt = fs.readFileSync(sf, 'utf8');
    for (const m of txt.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)) {
      definedVars.add(m[1]);
    }
  }
  const usedVars = new Map();
  for (const sf of styleFiles) {
    const rel = path.relative(ROOT, sf);
    const lines = fs.readFileSync(sf, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      for (const m of line.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,[^)]+)?\)/g)) {
        const name = m[1];
        if (!definedVars.has(name)) {
          const key = `${rel}:${name}`;
          if (!usedVars.has(key)) usedVars.set(key, []);
          usedVars.get(key).push(idx + 1);
        }
      }
    });
  }
  for (const [key, lineNums] of usedVars.entries()) {
    issues.push(`[css-token] Undefined CSS custom property ${key} (lines ${lineNums.join(', ')})`);
  }

  // 2B. Frontend & Server XSS / unsafe dynamic code hygiene
  const codeFiles = [
    ...walkFiles(path.join(ROOT, 'frontend', 'src'), ['.ts', '.tsx']),
    ...walkFiles(path.join(ROOT, 'server'), ['.ts']),
    path.join(ROOT, 'server.ts'),
  ];
  for (const file of codeFiles) {
    if (!fs.existsSync(file)) continue;
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    if (/dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\s*\(|new\s+Function\s*\(/.test(content)) {
      issues.push(`[security-xss] Unsafe HTML/eval construct found in ${rel}`);
    }
    if (/(LLAMA_API_KEY|OPENAI_API_KEY|SECRET_KEY)\s*[:=]\s*["'][A-Za-z0-9_\-]{16,}["']/.test(content)) {
      issues.push(`[security-secret] Potential hardcoded credential in ${rel}`);
    }
  }

  // 2C. Stale 4-factory copy & legacy middot glitches across main UI pages/components
  const uiFiles = [
    path.join(ROOT, 'frontend', 'src', 'pages', 'LandingPage.tsx'),
    path.join(ROOT, 'frontend', 'src', 'pages', 'AboutEvalPage.tsx'),
    path.join(ROOT, 'frontend', 'src', 'pages', 'TwinWorkspacePage.tsx'),
    path.join(ROOT, 'frontend', 'src', 'components', 'TopNav.tsx'),
  ];
  for (const file of uiFiles) {
    if (!fs.existsSync(file)) continue;
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    if (/\b4\s+(?:interconnected\s+)?(?:factories|plants)\b|\bfour\s+(?:interconnected\s+)?(?:factories|plants)\b/i.test(content)) {
      issues.push(`[stale-copy] Stale 4-factory reference found in ${rel}`);
    }
    if (/·/.test(content)) {
      issues.push(`[hallmark-middot] Legacy middot character '·' found in ${rel}`);
    }
  }

  record(
    'Gate 2: CSS Token, Security & Copy Hygiene',
    issues.length === 0,
    issues.length === 0 ? `0 issues (${definedVars.size} CSS tokens verified)` : `${issues.length} issue(s) detected`,
    issues
  );
}

function gate3TypecheckAndLint() {
  try {
    runShell('npm run lint');
    record('Gate 3: Dual TypeScript Lint', true, 'tsconfig.json + frontend/tsconfig.json clean');
  } catch (err) {
    const out = `${err.stdout || ''}\n${err.stderr || ''}`.trim().split('\n').slice(0, 30);
    record('Gate 3: Dual TypeScript Lint', false, 'TypeScript errors detected', out);
  }
}

function gate4NodeUnitTests() {
  try {
    const out = runShell(`${localBin('tsx')} --test server/causal.test.ts server/v5.test.ts`);
    const summaryLine = out.split('\n').filter((l) => l.includes('# tests') || l.includes('# pass') || l.includes('# fail'));
    record('Gate 4: Node Server Math, DT-CBF & v5 API Tests', true, 'All node:test cases passed', summaryLine);
  } catch (err) {
    const out = `${err.stdout || ''}\n${err.stderr || ''}`.trim().split('\n').slice(-25);
    record('Gate 4: Node Server Math, DT-CBF & v5 API Tests', false, 'Node unit test failure', out);
  }
}

function gate5VitestComponents() {
  try {
    const out = runShell(`${localBin('vitest')} run --config frontend/vite.config.ts`);
    const summaryLines = out.split('\n').filter((l) => l.includes('Test Files') || l.includes('Tests '));
    record('Gate 5: Frontend Vitest Component Suite', true, 'All component tests passed', summaryLines);
  } catch (err) {
    const out = `${err.stdout || ''}\n${err.stderr || ''}`.trim().split('\n').slice(-30);
    record('Gate 5: Frontend Vitest Component Suite', false, 'Vitest failure', out);
  }
}

function gate6BuildAndThreeLazySplit() {
  try {
    runShell('npm run build');
    const distDir = path.join(ROOT, 'frontend', 'dist');
    const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    const assetsDir = path.join(distDir, 'assets');
    const assets = fs.readdirSync(assetsDir);
    const threeChunk = assets.find((a) => a.startsWith('three-vendor') && a.endsWith('.js'));
    const entryJs = assets.find((a) => a.startsWith('index-') && a.endsWith('.js'));
    const issues = [];

    if (!threeChunk) {
      issues.push('Missing isolated three-vendor-*.js chunk in frontend/dist/assets/');
    } else {
      if (indexHtml.includes(threeChunk)) {
        issues.push(`index.html statically references ${threeChunk} — breaks lazy 3D loading`);
      }
      if (entryJs) {
        const entryContent = fs.readFileSync(path.join(assetsDir, entryJs), 'utf8');
        // Static top-level import from "./three-vendor..." would eagerly load Three.js on / and 2D /app
        const staticImportRe = new RegExp(`import\\s*[^;]*from\\s*["']\\.\\/${threeChunk.replace(/\./g, '\\.')}["']`);
        if (staticImportRe.test(entryContent)) {
          issues.push(`${entryJs} statically imports ${threeChunk} — Three.js would load eagerly on / and 2D /app`);
        }
      }
    }

    const threeSizeKb = threeChunk
      ? (fs.statSync(path.join(assetsDir, threeChunk)).size / 1024).toFixed(1)
      : '0';
    record(
      'Gate 6: Production Build & Three.js Lazy-Split Audit',
      issues.length === 0,
      issues.length === 0
        ? `Build green; ${threeChunk} (${threeSizeKb} KB) isolated & lazy-loaded`
        : 'Bundle split violation',
      issues
    );
  } catch (err) {
    const out = `${err.stdout || ''}\n${err.stderr || ''}`.trim().split('\n').slice(-25);
    record('Gate 6: Production Build & Three.js Lazy-Split Audit', false, 'Production build failed', out);
  }
}

async function gate7LiveHttpSmoke() {
  const issues = [];
  const sidA = `verify-a-${Date.now()}`;
  const sidB = `verify-b-${Date.now()}`;

  async function req(method, urlPath, { body, sessionId = sidA } = {}) {
    const res = await fetch(`${LIVE_BASE}${urlPath}`, {
      method,
      headers: {
        'X-Session-ID': sessionId,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json, text };
  }

  try {
    // 1. Health & version
    const health = await req('GET', '/api/health');
    const ver = String(health.json?.version || '');
    if (health.status !== 200 || (!ver.startsWith('5.0.0') && !ver.startsWith('4.0.0'))) {
      issues.push(`/api/health expected 200 & version 5.0.0*, got ${health.status} ${JSON.stringify(health.json)}`);
    }

    // 2. 5 Factories + Enterprise 5 plants / 7 links
    const factories = await req('GET', '/api/factories');
    const ids = (factories.json?.factories || factories.json || []).map((f) => f.factory_id || f.id);
    if (!ids.includes('apex_robotics_cell') || ids.length < 5) {
      issues.push(`/api/factories expected >=5 plants including apex_robotics_cell, got ${JSON.stringify(ids)}`);
    }

    const ent = await req('GET', '/api/enterprises/apex_industrial_corp');
    const entObj = ent.json?.enterprise;
    if (
      ent.status !== 200 ||
      (entObj?.factory_ids?.length ?? 0) !== 5 ||
      (entObj?.inter_system_links?.length ?? 0) !== 7
    ) {
      issues.push(`/api/enterprises/apex_industrial_corp expected 5 factory_ids & 7 inter_system_links, got status=${ent.status}`);
    }

    // 3. /api/what-if DT-CBF fields
    const whatIf = await req('POST', '/api/what-if', {
      body: {
        factory_id: 'apex_robotics_cell',
        interventions: { Servo_Bus_Voltage: 400 },
      },
    });
    if (
      whatIf.status !== 200 ||
      typeof whatIf.json?.cbf_certified !== 'boolean' ||
      typeof whatIf.json?.min_cbf_margin !== 'number' ||
      typeof whatIf.json?.cbf_margins !== 'object' ||
      whatIf.json?.cbf_margins === null
    ) {
      issues.push(`/api/what-if missing DT-CBF response fields: status=${whatIf.status} body=${whatIf.text.slice(0, 140)}`);
    }

    // 4. Autonomy + Stochastic + Chaos Inject + Apply-Fix
    const autoRes = await req('POST', '/api/enterprises/apex_industrial_corp/live/autonomy', {
      body: { autonomy_mode: 'autopilot' },
    });
    if (autoRes.status !== 200 || autoRes.json?.autonomy_mode !== 'autopilot') {
      issues.push(`/live/autonomy failed: ${autoRes.status}`);
    }

    const stochRes = await req('POST', '/api/enterprises/apex_industrial_corp/live/stochastic', {
      body: { spontaneous_shocks: true },
    });
    if (stochRes.status !== 200 || stochRes.json?.spontaneous_shocks !== true) {
      issues.push(`/live/stochastic failed: ${stochRes.status}`);
    }

    const injRes = await req('POST', '/api/enterprises/apex_industrial_corp/chaos/inject', {
      body: { mode: 'targeted', factory_id: 'apex_robotics_cell', severity: 3.5 },
    });
    if (injRes.status !== 200 || injRes.json?.active !== true) {
      issues.push(`/chaos/inject failed: ${injRes.status} ${injRes.text.slice(0, 120)}`);
    }

    const fixRes = await req('POST', '/api/enterprises/apex_industrial_corp/live/apply-fix', {
      body: { strategy: 'loto_approve', factory_id: 'apex_robotics_cell' },
    });
    if (fixRes.status !== 200) {
      issues.push(`/live/apply-fix (loto_approve) failed: ${fixRes.status} ${fixRes.text.slice(0, 120)}`);
    }

    // 5. Stress-test valid run + out-of-bounds rejection
    const stressBad = await req('POST', '/api/enterprises/apex_industrial_corp/stress-test', {
      body: { n_trials: 99, horizon_ticks: 20 },
    });
    if (stressBad.status !== 400 && stressBad.status !== 422) {
      issues.push(`/stress-test out-of-bounds n_trials=99 expected 400/422, got ${stressBad.status}`);
    }

    const stressOk = await req('POST', '/api/enterprises/apex_industrial_corp/stress-test', {
      body: { n_trials: 3, horizon_ticks: 12 },
    });
    if (stressOk.status !== 200 || (stressOk.json?.trials?.length ?? 0) !== 3) {
      issues.push(`/stress-test valid run expected 200 & 3 trials, got ${stressOk.status}`);
    }

    // 6. Path traversal rejection & session isolation check
    const trav = await req('GET', '/api/factories/..%2F..%2Fetc%2Fpasswd/manifest');
    if (trav.status !== 400 && trav.status !== 404) {
      issues.push(`Path traversal guard expected 400/404, got ${trav.status}`);
    }

    const stateB = await req('POST', '/api/enterprises/apex_industrial_corp/chaos/clear', { sessionId: sidB });
    if (stateB.status === 200 && stateB.json?.autonomy_mode === 'autopilot') {
      issues.push('Session isolation breach: Session B inherited Session A autopilot mode');
    }

    record(
      'Gate 7: Live HTTP/API Contract & Isolation Smoke',
      issues.length === 0,
      issues.length === 0 ? `All live v4.0 endpoints & isolation checks passed at ${LIVE_BASE}` : `${issues.length} live check(s) failed`,
      issues
    );
  } catch (err) {
    record('Gate 7: Live HTTP/API Contract & Isolation Smoke', false, `Could not reach ${LIVE_BASE}: ${err.message}`);
  }
}

async function main() {
  console.log('=== CausalTwin v4.0 Master Verification Harness ===');
  gate1PythonParity();
  gate2CssSecurityAndCopyHygiene();
  gate3TypecheckAndLint();
  gate4NodeUnitTests();
  gate5VitestComponents();
  gate6BuildAndThreeLazySplit();
  if (RUN_LIVE) {
    await gate7LiveHttpSmoke();
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  console.log('\n===================================================');
  console.log(`SCORECARD: ${passedCount}/${results.length} gates passed, ${failedCount} failed`);
  console.log('===================================================');
  process.exit(failedCount > 0 ? 1 : 0);
}

main();
