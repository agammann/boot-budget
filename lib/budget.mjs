const policyKeys = new Set(['maxImageBytes', 'requiredPaths']);
const controlCharacters = /[\u0000-\u001f\u007f]/u;

function validImagePath(path) {
  if (path === '/') return true;
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\\') || controlCharacters.test(path)) return false;
  return path.slice(1).split('/').every((component) => component && component !== '.' && component !== '..');
}

function rejectDuplicatePolicyKeys(text) {
  // JSON.parse already validated the syntax but kept only the last value per key.
  // Match whole strings so quotes, colons and braces in paths stay inside them.
  const tokens = /[{}]|("(?:[^"\\]|\\.)*")\s*(:)?/gu;
  const seen = new Set();
  let depth = 0;
  for (const [token, quoted, colon] of text.matchAll(tokens)) {
    if (token === '{') depth++;
    if (token === '}') depth--;
    if (depth !== 1 || !colon) continue;
    const name = JSON.parse(quoted);
    if (seen.has(name)) throw new Error(`Duplicate policy field ${JSON.stringify(name)}.`);
    seen.add(name);
  }
}

export function parsePolicy(text) {
  let policy;
  try {
    policy = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid policy JSON: ${error.message}`);
  }
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('Policy must be a JSON object.');
  rejectDuplicatePolicyKeys(text);
  const unknown = Object.keys(policy).find((name) => !policyKeys.has(name));
  if (unknown !== undefined) throw new Error(`Unknown policy field ${JSON.stringify(unknown)}.`);
  if (!Number.isSafeInteger(policy.maxImageBytes) || policy.maxImageBytes <= 0) {
    throw new Error('Policy maxImageBytes must be a positive integer byte count.');
  }
  const requiredPaths = Object.hasOwn(policy, 'requiredPaths') ? policy.requiredPaths : [];
  if (!Array.isArray(requiredPaths) || requiredPaths.some((path) => !validImagePath(path))) {
    throw new Error('Policy requiredPaths must be an array of absolute, canonical IFS paths.');
  }
  if (new Set(requiredPaths).size !== requiredPaths.length) throw new Error('Policy requiredPaths contains duplicates.');
  return { maxImageBytes: policy.maxImageBytes, requiredPaths };
}

function classify(before, after) {
  if (!before) return 'added';
  if (!after) return 'removed';
  if (before.kind !== after.kind) return 'type-changed';
  if (before.kind === 'symlink' && before.target !== after.target) return 'retargeted';
  if (before.kind === 'file' && before.sizeBytes !== after.sizeBytes) {
    return after.sizeBytes > before.sizeBytes ? 'grown' : 'shrunk';
  }
  return null;
}

function listedFileBytes(entry) {
  return entry?.kind === 'file' ? entry.sizeBytes : 0;
}

export function checkBudget({ baseline, candidate, policy, artifact }) {
  const oldEntries = new Map(baseline.entries.map((entry) => [entry.path, entry]));
  const newEntries = new Map(candidate.entries.map((entry) => [entry.path, entry]));
  const paths = new Set([...oldEntries.keys(), ...newEntries.keys()]);
  const changes = [];
  for (const path of paths) {
    const before = oldEntries.get(path) ?? null;
    const after = newEntries.get(path) ?? null;
    const change = classify(before, after);
    if (change) changes.push({ path, change, before, after, deltaBytes: listedFileBytes(after) - listedFileBytes(before) });
  }
  changes.sort((a, b) => Math.abs(b.deltaBytes) - Math.abs(a.deltaBytes)
    || b.deltaBytes - a.deltaBytes || a.path.localeCompare(b.path, 'en'));

  const requiredPaths = policy.requiredPaths.map((path) => ({ path, present: newEntries.has(path) }));
  const headroomBytes = policy.maxImageBytes - artifact.sizeBytes;
  return {
    schemaVersion: 1,
    passed: headroomBytes >= 0 && requiredPaths.every(({ present }) => present),
    artifact: {
      ...artifact,
      deltaBytes: artifact.baselineSizeBytes === null ? null : artifact.sizeBytes - artifact.baselineSizeBytes,
      limitBytes: policy.maxImageBytes,
      headroomBytes,
    },
    manifests: {
      baselineEntries: oldEntries.size,
      candidateEntries: newEntries.size,
      baselineMountpoint: baseline.mountpoint ?? null,
      candidateMountpoint: candidate.mountpoint ?? null,
    },
    requiredPaths,
    changes,
  };
}

const number = new Intl.NumberFormat('en-US');
const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];

function formatBytes(bytes, signed = false) {
  const absolute = Math.abs(bytes);
  const group = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, absolute)) / 10));
  const sign = bytes < 0 ? '-' : signed && bytes > 0 ? '+' : '';
  if (group === 0) return `${sign}${number.format(absolute)} B`;
  return `${sign}${(absolute / 1024 ** group).toFixed(2)} ${units[group]} (${sign}${number.format(absolute)} bytes)`;
}

const changeNames = {
  added: 'ADDED', removed: 'REMOVED', grown: 'GREW', shrunk: 'SHRANK', retargeted: 'LINK', 'type-changed': 'TYPE',
};

export function renderBudget(report) {
  const { artifact, manifests, requiredPaths, changes } = report;
  const rows = [
    `BOOT BUDGET  ${report.passed ? 'PASS' : 'FAIL'}`,
    `Artifact     ${artifact.name.replace(/[\u0000-\u001f\u007f]/gu, '?')}`,
    `Stored size  ${formatBytes(artifact.sizeBytes)}`,
    `Size limit   ${formatBytes(artifact.limitBytes)}`,
    artifact.headroomBytes < 0
      ? `Over limit   ${formatBytes(-artifact.headroomBytes)}`
      : `Headroom     ${formatBytes(artifact.headroomBytes)}`,
  ];
  if (artifact.deltaBytes !== null) rows.push(`vs baseline  ${formatBytes(artifact.deltaBytes, true)}`);
  if (requiredPaths.length) {
    const present = requiredPaths.filter((entry) => entry.present).length;
    rows.push(`Required     ${present}/${requiredPaths.length} paths present`);
    for (const entry of requiredPaths) if (!entry.present) rows.push(`  MISSING  ${entry.path}`);
  }
  if (manifests.baselineMountpoint !== manifests.candidateMountpoint) {
    rows.push(`Mountpoint   ${manifests.baselineMountpoint ?? '?'} -> ${manifests.candidateMountpoint ?? '?'}`);
  }
  rows.push('', 'Largest entry changes by reported file size');
  if (!changes.length) rows.push('  No size, path, or type changes.');
  for (const item of changes.slice(0, 12)) {
    const delta = formatBytes(item.deltaBytes, true);
    const note = item.change === 'retargeted' ? ` (${item.before.target} -> ${item.after.target})` : '';
    rows.push(`  ${changeNames[item.change].padEnd(7)} ${delta.padEnd(29)} ${item.path}${note}`);
  }
  if (changes.length > 12) rows.push(`  ${changes.length - 12} more changes available with --json.`);
  return rows.join('\n') + '\n';
}
