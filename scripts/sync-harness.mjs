#!/usr/bin/env node
/*
 * Paseo harness backup engine: live machine -> paseo-harness repo.
 *
 * Reverse direction of bootstrap.*: it reads the *live* Paseo install and writes
 * portable, sanitized artifacts into this repo, then optionally commits/pushes.
 *
 *   node scripts/sync-harness.mjs --dry-run      plan + security gate, no writes
 *   node scripts/sync-harness.mjs                plan + write files
 *   node scripts/sync-harness.mjs --commit-only  write + commit
 *   node scripts/sync-harness.mjs --push         write + commit + push origin HEAD:main
 *
 * Zero npm dependencies, Node 20+, identical behaviour on win32/darwin/linux.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HARNESS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_TIMEOUT_MS = 120_000;
const CHILD_TIMEOUT_MS = 60_000;
const GIT_BRANCH = 'main';
const PRIVACY_GIT_NAME = 'jinzhuwuyan';
const PRIVACY_GIT_EMAIL = 'jinzhuwuyan@users.noreply.github.com';
const PASEO_HOME_TOKEN = '{{PASEO_HOME}}';

// Runtime providers that must always land in the canonical Windows template form,
// so backing up from Linux/macOS/Windows yields identical config.template.json.
const CANONICAL_RUNTIME_PROVIDERS = {
  'minimax-code': ['cmd.exe', '/d', '/c', `${PASEO_HOME_TOKEN}\\runtime\\minimax-code\\run-mcode.cmd`],
  'qwen-code': ['cmd.exe', '/d', '/c', `${PASEO_HOME_TOKEN}\\runtime\\qwen-code\\run-qwen.cmd`],
  hermes: ['cmd.exe', '/d', '/c', `${PASEO_HOME_TOKEN}\\runtime\\hermes\\run-hermes.cmd`],
  pi: [
    `${PASEO_HOME_TOKEN}\\runtime\\node24\\node.exe`,
    `${PASEO_HOME_TOKEN}\\runtime\\pi\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js`,
  ],
  opencode: [`${PASEO_HOME_TOKEN}\\runtime\\opencode-cli\\node_modules\\@opencode\\cli\\bin\\opencode.exe`],
  'amp-acp': ['cmd.exe', '/d', '/c', `${PASEO_HOME_TOKEN}\\runtime\\amp-acp\\run-amp-acp.cmd`],
  openclaw: [
    `${PASEO_HOME_TOKEN}\\runtime\\node24\\node.exe`,
    `${PASEO_HOME_TOKEN}\\runtime\\openclaw\\node_modules\\openclaw\\openclaw.mjs`,
    'acp',
  ],
};

const RUNTIME_SKIP_DIRS = new Set(['node24']);
const RUNTIME_FILE_RE = /^package[.]json$|[.]cmd$|[.]sh$/i;
const TEXT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.markdown', '.txt', '.yaml', '.yml']);
const COPY_EXCLUDE_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.turbo', '.next', '.cache']);
const COPY_EXCLUDE_BASENAMES = new Set(['.ds_store', 'thumbs.db']);

const LF = String.fromCharCode(10);
const CR = String.fromCharCode(13);

// ------------------------------------------------------------------ utilities

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Regex source for a path where every separator matches 1-2 backslashes *or* slashes. */
function pathToPattern(value) {
  let out = '';
  for (const char of String(value)) {
    if (char === '\\' || char === '/') out += '[\\\\/]{1,2}';
    else out += escapeRe(char);
  }
  return out;
}

// Windows profile directory in either separator style and either escaping level.
const WINDOWS_USER_PATH_PATTERN = '[A-Za-z]:[\\\\/]{1,2}[Uu]sers[\\\\/]{1,2}[A-Za-z0-9._-]+';
const WINDOWS_USER_PATH_RE = new RegExp(WINDOWS_USER_PATH_PATTERN, 'g');
const WINDOWS_USER_PATH_TEST_RE = new RegExp(WINDOWS_USER_PATH_PATTERN, 'i');

function textToLf(text) {
  return String(text).split(CR + LF).join(LF).split(CR).join(LF);
}

function textToCrlf(text) {
  return textToLf(text).split(LF).join(CR + LF);
}

function isUtf8Text(buffer) {
  return !buffer.includes(0);
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function exists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function readBuffer(p) {
  try {
    return fs.readFileSync(p);
  } catch {
    return undefined;
  }
}

function readJson(p) {
  const buffer = readBuffer(p);
  if (buffer === undefined) return { error: `cannot read ${p}` };
  try {
    return { value: JSON.parse(buffer.toString('utf8')) };
  } catch (e) {
    return { error: `${p}: ${e.message}` };
  }
}

function isPathInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function isExcludedCopyName(name) {
  const lower = name.toLowerCase();
  if (COPY_EXCLUDE_BASENAMES.has(lower)) return true;
  if (/[.]log$/.test(lower)) return true;
  if (/[.]bak([.]|$)/.test(lower)) return true;
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  if (lower.includes('.secret')) return true;
  return false;
}

function listFiles(root) {
  const out = [];
  const stack = [{ abs: root, rel: '' }];
  while (stack.length) {
    const { abs, rel } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const childAbs = path.join(abs, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (COPY_EXCLUDE_DIRS.has(entry.name.toLowerCase())) continue;
        stack.push({ abs: childAbs, rel: childRel });
      } else if (entry.isFile() && !isExcludedCopyName(entry.name)) {
        out.push({ abs: childAbs, rel: childRel });
      }
    }
  }
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

// ------------------------------------------------------------ path sanitizer

const HOME_DIR_VARIANTS = (() => {
  const raw = os.homedir();
  const variants = new Set([raw, raw.split('\\').join('/'), raw.split('/').join('\\')]);
  return [...variants].filter((v) => v && v !== path.sep).sort((a, b) => b.length - a.length);
})();

function paseoHomeVariants(paseoHome) {
  return [...new Set([paseoHome, paseoHome.split(path.sep).join('/'), paseoHome.split(path.sep).join('\\')])].sort(
    (a, b) => b.length - a.length,
  );
}

function replaceAll(text, needle, replacement) {
  return needle ? String(text).split(needle).join(replacement) : String(text);
}

/** Turn absolute paseo-home paths into the portable {{PASEO_HOME}} token. */
function depaseoHomePath(text, paseoHome) {
  let out = String(text);
  for (const variant of paseoHomeVariants(paseoHome)) out = replaceAll(out, variant, PASEO_HOME_TOKEN);
  return out;
}

/** True when the text still points at this machine (home dir or login name). */
function isMachineLocal(text, paseoHome) {
  const stripped = depaseoHomePath(String(text), paseoHome).toLowerCase();
  for (const variant of HOME_DIR_VARIANTS) {
    if (variant && stripped.includes(variant.toLowerCase())) return true;
  }
  const user = os.userInfo().username.toLowerCase();
  if (user && new RegExp(`(^|[^a-z0-9._-])${escapeRe(user)}([^a-z0-9._-]|$)`).test(stripped)) return true;
  return WINDOWS_USER_PATH_TEST_RE.test(stripped);
}

function depaseoDeep(node, paseoHome) {
  if (typeof node === 'string') return depaseoHomePath(node, paseoHome);
  if (Array.isArray(node)) return node.map((value) => depaseoDeep(value, paseoHome));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [key, value] of Object.entries(node)) out[key] = depaseoDeep(value, paseoHome);
    return out;
  }
  return node;
}

function relayHostOf(endpoint) {
  const value = String(endpoint || '').trim();
  if (!value) return '';
  const withoutScheme = value.includes('://') ? value.slice(value.indexOf('://') + 3) : value;
  const host = withoutScheme.split('/')[0].split('?')[0];
  return host.includes(':') ? host.slice(0, host.lastIndexOf(':')) : host;
}

// --------------------------------------------------------- (a) config template

const SECRET_ENV_KEY_RE = /key|token|secret|password|passwd|credential|cookie|auth|bearer/i;
const SECRET_ENV_VALUE_RE = /(sk-|monid_|ghp_|github_pat_|AIza|Bearer\s+[A-Za-z0-9._-]{12,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.)/;
const SAFE_CONFIG_KEYS = new Set([
  'thinkingOptionId',
  'thinkingOptions',
  'modeId',
  'additionalModels',
  'models',
  'injectIntoAgents',
  'enableTerminalAgentHooks',
  'agentProfiles',
]);

function scrubSecretsDeep(node, pathPrefix, cleanedList, paseoHome) {
  if (typeof node === 'string') return depaseoHomePath(node, paseoHome);
  if (Array.isArray(node)) return node.map((item, idx) => scrubSecretsDeep(item, `${pathPrefix}[${idx}]`, cleanedList, paseoHome));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      const fullKey = pathPrefix ? `${pathPrefix}.${key}` : key;
      const asText = typeof value === 'string' ? value : '';
      if (!SAFE_CONFIG_KEYS.has(key) && SECRET_ENV_KEY_RE.test(key)) {
        cleanedList.push(fullKey);
        continue;
      }
      if (typeof value === 'string' && SECRET_ENV_VALUE_RE.test(asText)) {
        cleanedList.push(fullKey);
        continue;
      }
      out[key] = scrubSecretsDeep(value, fullKey, cleanedList, paseoHome);
    }
    return out;
  }
  return node;
}

function buildConfigTemplate(liveConfig, paseoHome, existingTemplate) {
  const notes = [];

  // Canonical commands: prefer whatever the committed template already uses
  // (as long as it is placeholder-clean), fall back to the built-in table.
  const canonicalFromTemplate = {};
  for (const [id, value] of Object.entries(existingTemplate?.agents?.providers || {})) {
    const command = value?.command;
    if (Array.isArray(command) && command.length && command.every((c) => typeof c === 'string' && !isMachineLocal(c, paseoHome))) {
      canonicalFromTemplate[id] = command;
    }
  }

  const providers = {};
  const droppedProviders = [];
  const cleanedEnv = [];
  for (const [id, raw] of Object.entries(liveConfig?.agents?.providers || {})) {
    if (!raw || typeof raw !== 'object') continue;
    if (id === 'omp') {
      droppedProviders.push(id);
      continue;
    }
    const copy = { ...raw };

    if (raw.env && typeof raw.env === 'object') {
      const env = {};
      for (const [key, value] of Object.entries(raw.env)) {
        const asText = typeof value === 'string' ? value : '';
        if (SECRET_ENV_KEY_RE.test(key) || SECRET_ENV_VALUE_RE.test(asText) || isMachineLocal(asText, paseoHome)) {
          cleanedEnv.push(`${id}.env.${key}`);
          continue;
        }
        env[key] = value;
      }
      copy.env = env;
    }

    if (Array.isArray(copy.command)) {
      if (CANONICAL_RUNTIME_PROVIDERS[id]) {
        copy.command = canonicalFromTemplate[id] || CANONICAL_RUNTIME_PROVIDERS[id];
      }
      copy.command = copy.command.map((entry) => (typeof entry === 'string' ? depaseoHomePath(entry, paseoHome) : entry));
    } else {
      delete copy.command;
    }

    // Everything else (headers, extra fields, model base urls, ...) gets secret-scrubbed and tokenised.
    const sanitized = scrubSecretsDeep(copy, id, cleanedEnv, paseoHome);
    if (isMachineLocal(JSON.stringify(sanitized), paseoHome)) {
      droppedProviders.push(id);
      continue;
    }
    providers[id] = sanitized;
  }

  const out = {};
  if (liveConfig && 'pluginsEnabled' in liveConfig) out.pluginsEnabled = liveConfig.pluginsEnabled;
  const daemon = {};
  for (const key of ['mcp', 'tools', 'enableTerminalAgentHooks', 'agentProfiles']) {
    if (liveConfig?.daemon && key in liveConfig.daemon) {
      daemon[key] = key === 'mcp'
        ? scrubSecretsDeep(liveConfig.daemon[key], 'daemon.mcp', cleanedEnv, paseoHome)
        : depaseoDeep(liveConfig.daemon[key], paseoHome);
    }
  }
  if (Object.keys(daemon).length) out.daemon = daemon;
  out.agents = { providers };

  if (droppedProviders.length) notes.push(`dropped non-portable providers: ${droppedProviders.join(', ')}`);
  if (cleanedEnv.length) notes.push(`cleaned env: ${cleanedEnv.join(', ')}`);

  const relayHosts = new Set();
  for (const key of ['endpoint', 'publicEndpoint']) {
    const host = relayHostOf(liveConfig?.daemon?.relay?.[key]);
    if (host) relayHosts.add(host);
  }
  return { json: `${JSON.stringify(out, null, 2)}${LF}`, notes, relayHosts: [...relayHosts] };
}

// ---------------------------------------------------- (b) managed plugins list

function resolveNpmPluginSource(pluginsRoot, id, paseoHome) {
  const idRoot = path.join(pluginsRoot, id);
  if (!exists(idRoot)) return '';
  let versions;
  try {
    versions = fs.readdirSync(idRoot);
  } catch {
    return '';
  }
  for (const version of versions) {
    const modules = path.join(idRoot, version, 'node_modules');
    if (!exists(modules)) continue;
    let packages;
    try {
      packages = fs.readdirSync(modules);
    } catch {
      continue;
    }
    for (const pkg of packages) {
      if (pkg.startsWith('.')) continue;
      const names = [];
      if (pkg.startsWith('@')) {
        try {
          for (const scoped of fs.readdirSync(path.join(modules, pkg))) names.push(`${pkg}/${scoped}`);
        } catch {}
      } else {
        names.push(pkg);
      }
      for (const name of names) {
        if (name !== id) continue;
        const manifest = readJson(path.join(modules, ...name.split('/'), 'package.json'));
        const packageName = typeof manifest.value?.name === 'string' ? manifest.value.name : name;
        return `npm:${depaseoHomePath(packageName, paseoHome)}`;
      }
    }
  }
  return '';
}

function buildManagedPlugins(liveConfig, paseoHome) {
  const pluginsRoot = path.join(paseoHome, 'plugins');
  const localRoot = path.join(paseoHome, 'local-plugins');
  const sourcesRead = readJson(path.join(pluginsRoot, 'sources.json'));
  if (sourcesRead.error) {
    return { json: `[]${LF}`, notes: [sourcesRead.error], localIds: listLocalPluginIds(liveConfig, localRoot), managedIds: [] };
  }
  const sources = sourcesRead.value && typeof sourcesRead.value === 'object' ? sourcesRead.value : {};
  const configPlugins = liveConfig?.plugins && typeof liveConfig.plugins === 'object' ? liveConfig.plugins : null;

  const localIds = new Set(listLocalPluginIds(liveConfig, localRoot));
  const entries = [];
  const unresolved = [];
  const candidateIds = new Set([...Object.keys(sources), ...Object.keys(configPlugins || {})]);
  for (const id of [...candidateIds].sort()) {
    if (localIds.has(id)) continue;
    if (configPlugins && !(id in configPlugins)) continue;
    const source = sources[id];
    const registryId = typeof source?.registry?.id === 'string' ? source.registry.id.trim() : '';
    let resolved = registryId;
    if (!resolved && source?.kind === 'npm') resolved = resolveNpmPluginSource(pluginsRoot, id, paseoHome) || `npm:${id}`;
    if (!resolved && typeof source?.remote === 'string' && source.remote.trim()) resolved = source.remote.trim();
    if (!resolved && !source) resolved = `npm:${id}`;
    if (!resolved) {
      unresolved.push(id);
      continue;
    }
    if (isMachineLocal(resolved, paseoHome)) {
      unresolved.push(id);
      continue;
    }
    entries.push({ id, source: resolved, enabled: configPlugins?.[id]?.enabled ?? true });
  }
  const notes = unresolved.length ? `unresolved source for: ${unresolved.join(', ')}` : '';
  return { json: `${JSON.stringify(entries.sort((a, b) => (a.id < b.id ? -1 : 1)), null, 2)}${LF}`, notes, localIds: [...localIds].sort(), managedIds: entries.map((e) => e.id) };
}

function listLocalPluginIds(liveConfig, localRoot) {
  return Object.entries(liveConfig?.plugins || {})
    .filter(([, value]) => typeof value?.path === 'string' && value.path && isPathInside(localRoot, path.resolve(value.path)))
    .map(([id]) => id)
    .sort();
}

// ----------------------------------------------------------- (c/d/e) tree sync

function syncTree({ liveRoot, repoRoot, label, changes }) {
  const writes = new Map();
  const deletes = [];
  const stats = { added: 0, updated: 0, deleted: 0, unchanged: 0 };
  if (!exists(liveRoot)) return { writes, deletes, stats, missing: true };
  for (const file of listFiles(liveRoot)) {
    const repoAbs = path.join(repoRoot, ...file.rel.split('/'));
    const liveBuffer = readBuffer(file.abs);
    if (liveBuffer === undefined) continue;
    const buffer = isUtf8Text(liveBuffer) ? Buffer.from(textToLf(liveBuffer.toString('utf8')), 'utf8') : liveBuffer;
    const existing = readBuffer(repoAbs);
    if (existing && existing.equals(buffer)) {
      stats.unchanged += 1;
      continue;
    }
    if (existing) stats.updated += 1;
    else stats.added += 1;
    writes.set(`${label}/${file.rel}`, { abs: repoAbs, buffer });
    changes.push(`${label}: ${existing ? 'update' : 'add'} ${file.rel}`);
  }
  for (const file of exists(repoRoot) ? listFiles(repoRoot) : []) {
    if (exists(path.join(liveRoot, ...file.rel.split('/')))) continue;
    const repoAbs = path.join(repoRoot, ...file.rel.split('/'));
    if (!exists(repoAbs)) continue;
    deletes.push(repoAbs);
    stats.deleted += 1;
    changes.push(`${label}: delete ${file.rel}`);
  }
  return { writes, deletes, stats, missing: false };
}

// -------------------------------------------------------------- security gate

const SECRET_RULES = [
  ['monid_api_key', /monid_(?:live|test)_[A-Za-z0-9_-]{8,}/g],
  ['openai_style_key', /\bsk-[A-Za-z0-9_-]{16,}/g],
  ['github_token', /\bgh[pousr]_[A-Za-z0-9]{16,}/g],
  ['github_pat', /\bgithub_pat_[A-Za-z0-9_]{20,}/g],
  ['google_api_key', /\bAIza[0-9A-Za-z_-]{25,}/g],
  ['aws_access_key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['private_key_block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['slack_token', /\bxox[baprs]-[0-9A-Za-z-]{16,}/g],
];

// Setup snippets in docs use obvious dummy values; only the matched *value* shape
// is allowed through, so a real key in the same sentence still fails the gate.
const PLACEHOLDER_VALUE_RE = /^(?:[a-z][a-z0-9]*_)*your[_-]?(?:api[_-]?key|apikey|access[_-]?token|token|secret|key|password|passwd|credential)s?(?:[_-][a-z][a-z0-9]*)?$/i;
const PLACEHOLDER_WORD_RE = /(example|placeholder|changeme|replace[_-]?me|dummy|deadbeef)/i;

function isPlaceholderSecret(matched) {
  return PLACEHOLDER_VALUE_RE.test(matched) || PLACEHOLDER_WORD_RE.test(matched) || /([xX*])\1{5,}/.test(matched);
}

function buildMachineRules(extraForbidden) {
  const user = os.userInfo().username;
  const rules = [
    ['os_username', new RegExp(`(?<![A-Za-z0-9._-])${escapeRe(user)}(?![A-Za-z0-9._-])`, 'gi')],
    ['windows_user_path', new RegExp(WINDOWS_USER_PATH_PATTERN, 'g')],
    ['macos_user_path', /\/Users\/[A-Za-z0-9._-]+/g],
    ['linux_user_path', /\/home\/[A-Za-z0-9._-]+/g],
    ['corp_domain', /woa[.]com|tencent[.]com/gi],
  ];
  for (const variant of HOME_DIR_VARIANTS) rules.push(['home_path', new RegExp(pathToPattern(variant), 'g')]);
  for (const token of extraForbidden) {
    const value = String(token || '').trim();
    if (value.length < 4) continue;
    rules.push(['relay_host', new RegExp(escapeRe(value), 'gi')]);
  }
  return rules;
}

function scanText(text, rules) {
  const hits = [];
  const seen = new Set();
  const lines = textToLf(text).split(LF);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const [name, re] of rules) {
      const matches = [...line.matchAll(re)];
      if (!matches.length) continue;
      const secretLike = SECRET_RULES.some(([ruleName]) => ruleName === name);
      if (secretLike && matches.every((m) => isPlaceholderSecret(m[0]))) continue;
      const key = `${i + 1}|${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({ line: i + 1, rule: name });
      if (hits.length > 200) return hits;
    }
  }
  return hits;
}

function collectRepoFiles(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name.toLowerCase() === 'node_modules') continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(abs);
      else if (entry.isFile()) out.push({ abs, rel: toPosix(path.relative(root, abs)) });
    }
  }
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

function runSecurityGate({ candidates, repoRoot, rules }) {
  const contents = new Map();
  for (const file of collectRepoFiles(repoRoot)) {
    contents.set(file.rel, candidates.get(file.rel)?.buffer ?? readBuffer(file.abs));
  }
  for (const [rel, value] of candidates) {
    if (!contents.has(rel)) contents.set(rel, value.buffer);
  }
  const violations = [];
  for (const [rel, buffer] of contents) {
    if (!buffer || !isUtf8Text(buffer)) continue;
    for (const hit of scanText(buffer.toString('utf8'), rules)) violations.push({ rel, ...hit });
  }
  const selfBuffer = readBuffer(SCRIPT_PATH);
  const selfHits = selfBuffer ? scanText(selfBuffer.toString('utf8'), rules) : [];
  return { violations, selfHits, fileCount: contents.size };
}

// ----------------------------------------------------------------------- git

function runCommand(command, args, options = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
      });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e?.message || e) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      killProcessTree(child);
      settle({ code: -1, stdout, stderr: `${stderr}\n[timeout after ${options.timeoutMs || CHILD_TIMEOUT_MS}ms]` });
    }, options.timeoutMs || CHILD_TIMEOUT_MS);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    // Never let a child block on stdin.
    try {
      child.stdin.end();
    } catch {}
    child.on('error', (e) => settle({ code: -1, stdout, stderr: String(e?.message || e) }));
    child.on('close', (code) => settle({ code: code === null ? -1 : code, stdout, stderr }));
  });
}

function killProcessTree(child) {
  try {
    child.stdin.destroy();
  } catch {}
  if (process.platform === 'win32' && child.pid) {
    try {
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      killer.on('error', () => {
        try {
          child.kill('SIGKILL');
        } catch {}
      });
      return;
    } catch {}
  }
  try {
    child.kill('SIGKILL');
  } catch {}
}

let gitBinary = null;
async function git(args, options = {}) {
  const order = gitBinary ? [gitBinary] : process.platform === 'win32' ? ['git.exe', 'git'] : ['git'];
  let last = { code: -1, stdout: '', stderr: 'git not found' };
  for (const candidate of order) {
    last = await runCommand(candidate, ['-C', HARNESS_ROOT, '--no-pager', ...args], options);
    if (last.code === 0 || !/ENOENT|not found/i.test(last.stderr)) {
      gitBinary = candidate;
      return last;
    }
  }
  return last;
}

async function runGitPhase(opts, areas) {
  const emailRead = await git(['config', '--local', 'user.email']);
  const currentEmail = emailRead.stdout.trim();
  if (!currentEmail || /woa[.]com|tencent[.]com/i.test(currentEmail)) {
    await git(['config', '--local', 'user.name', PRIVACY_GIT_NAME]);
    await git(['config', '--local', 'user.email', PRIVACY_GIT_EMAIL]);
    console.log(`git identity set to ${PRIVACY_GIT_NAME} <${PRIVACY_GIT_EMAIL}>`);
  }

  const added = await git(['add', '-A']);
  if (added.code !== 0) {
    console.error(`x git add failed: ${added.stderr.trim()}`);
    return 1;
  }

  const tracked = await git(['ls-files', '-z']);
  if (tracked.code === 0) {
    const executables = tracked.stdout
      .split('\0')
      .filter((rel) => /\.(sh|mjs)$/i.test(rel))
      .filter((rel) => exists(path.join(HARNESS_ROOT, rel)));
    for (let i = 0; i < executables.length; i += 100) {
      const chunk = executables.slice(i, i + 100);
      const chmod = await git(['update-index', '--chmod=+x', '--', ...chunk]);
      if (chmod.code !== 0) console.log(`! git update-index --chmod failed for ${chunk.length} path(s): ${chmod.stderr.trim()}`);
    }
  }

  const status = await git(['status', '--porcelain']);
  if (status.code !== 0) {
    console.error(`x git status failed: ${status.stderr.trim()}`);
    return 1;
  }
  if (!status.stdout.trim()) {
    console.log('git: nothing to commit (working tree clean)');
  } else {
    const message = opts.message || `chore(backup): sync Paseo harness (${[...new Set(areas)].slice(0, 6).join(', ') || 'config'})`;
    const commit = await git(['commit', '-m', message]);
    if (commit.code !== 0) {
      console.error(`x git commit failed: ${(commit.stderr || commit.stdout).trim()}`);
      return 1;
    }
    console.log(`committed: ${message}`);
  }

  if (!opts.push) {
    if (status.stdout.trim()) console.log('git: commit-only run, push skipped');
    return 0;
  }

  let ahead = await git(['rev-list', '--count', `origin/${GIT_BRANCH}..HEAD`]);
  if (ahead.code !== 0) ahead = await git(['rev-list', '--count', 'HEAD']);
  if (ahead.code !== 0) {
    console.error(`x cannot count unpushed commits: ${ahead.stderr.trim()}`);
    return 1;
  }
  const aheadCount = Number.parseInt(ahead.stdout.trim(), 10);
  if (Number.isFinite(aheadCount) && aheadCount === 0) {
    console.log(`git: nothing ahead of origin/${GIT_BRANCH}, push skipped`);
    return 0;
  }
  console.log(`git: pushing ${Number.isFinite(aheadCount) ? aheadCount : '?'} commit(s) to origin HEAD:${GIT_BRANCH}`);
  const pushed = await git(['push', 'origin', `HEAD:${GIT_BRANCH}`], { timeoutMs: CHILD_TIMEOUT_MS });
  if (pushed.code !== 0) {
    console.error(`x git push failed: ${(pushed.stderr || pushed.stdout).trim()}`);
    return 1;
  }
  console.log(`pushed to origin/${GIT_BRANCH}`);
  return 0;
}

// ---------------------------------------------------------------------- main

const USAGE = `Usage: node scripts/sync-harness.mjs [options]

Back up the live Paseo harness into this repo (sanitized, zero-secret).

Options:
  --paseo-home <dir>   Live Paseo home (default: $HOME/.paseo)
  --agents-md <path>   AGENTS.md mirrored into AGENTS.template.md
                       (default: <repo>/../AGENTS.md when it exists)
  --dry-run            Compute diffs and run the security gate without writing
                       files, committing, or pushing
  --commit-only        Write files, run the gate, then commit (no push)
  --push               Write files, run the gate, commit and push HEAD:${GIT_BRANCH}
  --message <msg>      Override the commit message
  -h, --help           Show this help

Exit codes: 0 ok, 1 error, 2 security gate failure, 3 hard timeout.`;

function parseArgs(argv) {
  const opts = {
    paseoHome: path.join(os.homedir(), '.paseo'),
    agentsMd: null,
    dryRun: false,
    push: false,
    commitOnly: false,
    message: null,
    help: false,
  };
  const errors = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const takeValue = () => argv[++i];
    if (arg === '--paseo-home') {
      const value = takeValue();
      if (!value) errors.push('--paseo-home needs a directory');
      else opts.paseoHome = path.resolve(value);
    } else if (arg === '--agents-md') {
      const value = takeValue();
      if (!value) errors.push('--agents-md needs a path');
      else opts.agentsMd = path.resolve(value);
    } else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--push') opts.push = true;
    else if (arg === '--commit-only') opts.commitOnly = true;
    else if (arg === '--message') {
      const value = takeValue();
      if (!value) errors.push('--message needs a string');
      else opts.message = value;
    } else if (arg === '-h' || arg === '--help') opts.help = true;
    else errors.push(`unknown argument: ${arg}`);
  }
  if (opts.push && opts.commitOnly) errors.push('--push and --commit-only are mutually exclusive');
  if (!opts.agentsMd) {
    const candidate = path.resolve(HARNESS_ROOT, '..', 'AGENTS.md');
    if (exists(candidate)) opts.agentsMd = candidate;
  }
  return { opts, errors };
}

async function main(opts) {
  const startedAt = Date.now();
  console.log(`sync-harness: ${os.platform()} ${os.arch} — paseoHome=${opts.paseoHome}`);
  if (!exists(opts.paseoHome)) {
    console.error(`x Paseo home not found: ${opts.paseoHome}`);
    return 1;
  }
  const configRead = readJson(path.join(opts.paseoHome, 'config.json'));
  if (configRead.error) {
    console.error(`x live config unreadable: ${configRead.error}`);
    return 1;
  }
  const liveConfig = configRead.value;

  // Candidates are repo-relative paths -> { abs, buffer }.
  const candidates = new Map();
  const deletes = [];
  const changes = [];
  const areas = [];
  const addCandidate = (rel, value) => candidates.set(rel, value);

  // (a) sanitized config.template.json
  const templatePath = path.join(HARNESS_ROOT, 'config.template.json');
  const configStep = buildConfigTemplate(liveConfig, opts.paseoHome, readJson(templatePath).value);
  const configBuffer = Buffer.from(configStep.json, 'utf8');
  const templateOld = readBuffer(templatePath);
  if (!templateOld || !templateOld.equals(configBuffer)) addCandidate('config.template.json', { abs: templatePath, buffer: configBuffer });
  console.log(
    `- config.template.json: ${templateOld && !candidates.has('config.template.json') ? 'unchanged' : 'would update'}${
      configStep.notes.length ? ` (${configStep.notes.join('; ')})` : ''
    }`,
  );
  if (candidates.has('config.template.json')) {
    changes.push('config.template.json: update');
    areas.push('config');
  }

  // (b) managed-plugins.json
  const managedPath = path.join(HARNESS_ROOT, 'managed-plugins.json');
  const pluginsStep = buildManagedPlugins(liveConfig, opts.paseoHome);
  const managedBuffer = Buffer.from(pluginsStep.json, 'utf8');
  const managedOld = readBuffer(managedPath);
  if (!managedOld || !managedOld.equals(managedBuffer)) addCandidate('managed-plugins.json', { abs: managedPath, buffer: managedBuffer });
  console.log(
    `- managed-plugins.json: ${pluginsStep.managedIds.length} managed plugin(s) [${pluginsStep.managedIds.join(', ')}]${
      pluginsStep.notes ? ` — ${pluginsStep.notes}` : ''
    }`,
  );
  if (candidates.has('managed-plugins.json')) {
    changes.push(`managed-plugins.json: ${managedOld ? 'update' : 'add'} (${pluginsStep.managedIds.length} entries)`);
    areas.push('managed-plugins');
  }

  // (c) active local plugins -> plugins/<id> (full source, two-way deletions)
  const localRoot = path.join(opts.paseoHome, 'local-plugins');
  const pluginsRepoRoot = path.join(HARNESS_ROOT, 'plugins');
  const configuredLocal = listLocalPluginIds(liveConfig, localRoot);
  const repoLocal = exists(pluginsRepoRoot)
    ? fs
        .readdirSync(pluginsRepoRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && exists(path.join(localRoot, entry.name)))
        .map((entry) => entry.name)
    : [];
  const syncIds = [...new Set([...configuredLocal, ...repoLocal])].sort();
  let pluginFileChanges = 0;
  for (const id of syncIds) {
    const step = syncTree({ liveRoot: path.join(localRoot, id), repoRoot: path.join(pluginsRepoRoot, id), label: `plugins/${id}`, changes });
    for (const [rel, value] of step.writes) addCandidate(rel, value);
    deletes.push(...step.deletes);
    pluginFileChanges += step.stats.added + step.stats.updated + step.stats.deleted;
    console.log(
      `- plugins/${id}: ${step.stats.added} added, ${step.stats.updated} updated, ${step.stats.deleted} deleted, ${step.stats.unchanged} unchanged`,
    );
  }
  if (pluginFileChanges) areas.push(`plugins/${syncIds.join(',plugins/')}`);
  console.log(`- local plugins: ${syncIds.length} active [${syncIds.join(', ')}]; ${configuredLocal.length} referenced by config.plugins`);

  // (d) runtime wrappers (only sync tracked runtime dirs so internal Paseo runtime folders like 'opencode' are never swept in)
  const repoRuntimeRoot = path.join(HARNESS_ROOT, 'runtime');
  const trackedRuntimeNames = new Set(
    exists(repoRuntimeRoot)
      ? fs.readdirSync(repoRuntimeRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
      : [],
  );
  const runtimeRoot = path.join(opts.paseoHome, 'runtime');
  const runtimeDirs = exists(runtimeRoot)
    ? fs
        .readdirSync(runtimeRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && trackedRuntimeNames.has(entry.name) && !RUNTIME_SKIP_DIRS.has(entry.name))
    : [];
  let runtimeChanges = 0;
  for (const dir of runtimeDirs) {
    let entries;
    try {
      entries = fs.readdirSync(path.join(runtimeRoot, dir.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !RUNTIME_FILE_RE.test(entry.name)) continue;
      const buffer = readBuffer(path.join(runtimeRoot, dir.name, entry.name));
      if (!buffer || !isUtf8Text(buffer)) continue;
      let text = textToLf(buffer.toString('utf8'));
      // Wrappers are executed as-is, so keep real shell syntax: home dir tokens,
      // not {{PASEO_HOME}} (which only bootstrap substitutes inside config JSON).
      const homeToken = /[.]cmd$/i.test(entry.name) ? '%USERPROFILE%' : '$HOME';
      for (const variant of HOME_DIR_VARIANTS) text = replaceAll(text, variant, homeToken);
      text = /[.]cmd$/i.test(entry.name) ? textToCrlf(text) : textToLf(text);
      const outBuffer = Buffer.from(text, 'utf8');
      const repoAbs = path.join(HARNESS_ROOT, 'runtime', dir.name, entry.name);
      const rel = `runtime/${dir.name}/${entry.name}`;
      const old = readBuffer(repoAbs);
      if (old && old.equals(outBuffer)) continue;
      addCandidate(rel, { abs: repoAbs, buffer: outBuffer });
      runtimeChanges += 1;
      changes.push(`${rel}: ${old ? 'update' : 'add'}`);
    }
  }
  console.log(`- runtime wrappers: ${runtimeChanges} file(s) to write from ${runtimeDirs.length} dir(s), siblings preserved`);
  if (runtimeChanges) areas.push('runtime');

  // (e) tracked portable skills (Paseo-managed installs are protected)
  const skillsRepoRoot = path.join(HARNESS_ROOT, 'skills');
  const agentsSkillsRoot = path.join(os.homedir(), '.agents', 'skills');
  const skillIds = exists(skillsRepoRoot)
    ? fs.readdirSync(skillsRepoRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    : [];
  let skillChanges = 0;
  for (const id of skillIds) {
    const liveSkill = path.join(agentsSkillsRoot, id);
    if (!exists(liveSkill)) continue;
    if (exists(path.join(liveSkill, '.paseo-managed-files.json'))) {
      console.log(`- skills/${id}: protected (live copy has a Paseo-managed manifest)`);
      continue;
    }
    const step = syncTree({ liveRoot: liveSkill, repoRoot: path.join(skillsRepoRoot, id), label: `skills/${id}`, changes });
    for (const [rel, value] of step.writes) addCandidate(rel, value);
    deletes.push(...step.deletes);
    skillChanges += step.stats.added + step.stats.updated + step.stats.deleted;
    console.log(
      `- skills/${id}: ${step.stats.added} added, ${step.stats.updated} updated, ${step.stats.deleted} deleted, ${step.stats.unchanged} unchanged`,
    );
  }
  console.log(`- portable skills: ${skillIds.length} tracked [${skillIds.join(', ') || 'none'}]`);
  if (skillChanges) areas.push('skills');

  // (f) AGENTS.template.md
  const agentsTarget = path.join(HARNESS_ROOT, 'AGENTS.template.md');
  if (opts.agentsMd && exists(opts.agentsMd)) {
    const buffer = Buffer.from(textToLf(readBuffer(opts.agentsMd).toString('utf8')), 'utf8');
    const old = readBuffer(agentsTarget);
    if (!old || !old.equals(buffer)) {
      addCandidate('AGENTS.template.md', { abs: agentsTarget, buffer });
      changes.push(`AGENTS.template.md: ${old ? 'update' : 'add'}`);
      areas.push('AGENTS.template.md');
    }
    console.log(`- AGENTS.template.md: ${candidates.has('AGENTS.template.md') ? 'would update' : 'unchanged'} (source ${toPosix(opts.agentsMd)})`);
  } else {
    console.log('- AGENTS.template.md: no AGENTS.md source, left untouched');
  }

  // (g) zero-secret / zero-PII gate over repo + generated candidates
  const rules = [...SECRET_RULES, ...buildMachineRules(configStep.relayHosts)];
  const gate = runSecurityGate({ candidates, repoRoot: HARNESS_ROOT, rules });
  if (gate.selfHits.length) {
    for (const hit of gate.selfHits.slice(0, 10)) console.error(`sync-harness.mjs:${hit.line} — matched ${hit.rule}`);
    console.error('x the scanner source itself matches a forbidden literal');
    return 2;
  }
  if (gate.violations.length) {
    console.error(`x SECURITY GATE FAILED: ${gate.violations.length} violation(s) across ${gate.fileCount} file(s)`);
    for (const v of gate.violations.slice(0, 60)) console.error(`${v.rel}:${v.line} — matched ${v.rule}`);
    if (gate.violations.length > 60) console.error(`... and ${gate.violations.length - 60} more`);
    console.error('  (values are never printed; nothing was written, committed, or pushed)');
    return 2;
  }
  console.log(`- security gate: PASS — 0 violations in ${gate.fileCount} file(s), ${configStep.relayHosts.length} dynamic forbidden token(s)`);

  // apply
  if (opts.dryRun) {
    console.log('');
    console.log(`DRY RUN: ${candidates.size} file(s) would be written, ${deletes.length} stale file(s) would be deleted. Nothing changed.`);
  } else {
    for (const { abs, buffer } of candidates.values()) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, buffer);
    }
    for (const abs of deletes) {
      try {
        fs.unlinkSync(abs);
      } catch (e) {
        console.log(`! could not delete ${toPosix(path.relative(HARNESS_ROOT, abs))}: ${e.message}`);
      }
    }
    console.log(`wrote ${candidates.size} file(s), removed ${deletes.length} stale file(s)`);
  }

  if (changes.length) {
    console.log('');
    console.log('Changes:');
    for (const line of changes.slice(0, 60)) console.log(`  ${line}`);
    if (changes.length > 60) console.log(`  ... ${changes.length - 60} more`);
  }

  if (opts.dryRun) return 0;
  if (opts.push || opts.commitOnly) return runGitPhase(opts, areas);
  console.log('files written; use --commit-only or --push to record the backup in git');
  return 0;
}

const { opts, errors } = parseArgs(process.argv.slice(2));
if (opts.help) {
  console.log(USAGE);
  process.exit(0);
}
if (errors.length) {
  for (const message of errors) console.error(`x ${message}`);
  console.error(USAGE);
  process.exit(1);
}

const watchdog = setTimeout(() => {
  console.error(`x sync-harness exceeded the ${SCRIPT_TIMEOUT_MS / 1000}s hard timeout, aborting`);
  process.exit(3);
}, SCRIPT_TIMEOUT_MS);

let exitCode = 1;
try {
  exitCode = await main(opts);
} catch (e) {
  console.error(`x unexpected error: ${e?.stack || e}`);
  exitCode = 1;
} finally {
  clearTimeout(watchdog);
}
process.exit(exitCode);
