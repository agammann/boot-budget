import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkBudget, parsePolicy } from '../lib/budget.mjs';

const executable = fileURLToPath(new URL('../boot-budget.mjs', import.meta.url));

function listing(fileRows) {
  return ['Offset Size Name', '0 40 Image-header mountpoint=/', '40 60 Image-directory',
    '---- ---- Root-dirent', ...fileRows, 'Checksums: image=0x6f12a066', ''].join('\n');
}

function cliFixture(t, candidateContents) {
  const dir = mkdtempSync(join(tmpdir(), 'boot-budget-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const image = join(dir, 'release candidate.ifs');
  const baseline = join(dir, 'baseline manifest.txt');
  const candidate = join(dir, 'candidate manifest.txt');
  const policy = join(dir, 'policy.json');
  writeFileSync(image, Buffer.alloc(1024));
  writeFileSync(baseline, listing(['a0 10 proc/boot/startup-task']));
  writeFileSync(candidate, Buffer.concat([
    Buffer.from([0xff, 0xfe]), Buffer.from(candidateContents.replaceAll('\n', '\r\n'), 'utf16le'),
  ]));
  return {
    policy,
    args: ['check', '--baseline', baseline, '--image', image, '--policy', policy, '--listing', candidate, '--json'],
  };
}

test('the CLI measures the artifact, decodes BOM-marked Windows exports, and accepts equality', (t) => {
  const { policy, args } = cliFixture(t, listing(['a0 500 proc/boot/startup-task']));
  writeFileSync(policy, JSON.stringify({ maxImageBytes: 1024, requiredPaths: ['/proc/boot/startup-task'] }));
  const result = spawnSync(process.execPath, [executable, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.artifact.sizeBytes, 1024);
  assert.equal(report.artifact.headroomBytes, 0);
  assert.equal(report.changes[0].deltaBytes, 0x500 - 0x10);
  assert.equal(report.passed, true);
});

test('a trailing space in a listed filename cannot satisfy an exact required path', (t) => {
  const { policy, args } = cliFixture(t, listing(['a0 13 etc/boot.conf ']));
  writeFileSync(policy, JSON.stringify({ maxImageBytes: 2048, requiredPaths: ['/etc/boot.conf'] }));
  const result = spawnSync(process.execPath, [executable, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.requiredPaths, [{ path: '/etc/boot.conf', present: false }]);
  assert.ok(report.changes.some(({ path }) => path === '/etc/boot.conf '));
});

test('the CLI rejects duplicate size limits before a larger limit can override the first', (t) => {
  const { policy, args } = cliFixture(t, listing(['a0 10 proc/boot/startup-task']));
  for (const key of ['maxImageBytes', 'max\\u0049mageBytes']) {
    writeFileSync(policy, `{"maxImageBytes":512,"${key}":2048}`);
    const result = spawnSync(process.execPath, [executable, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /Duplicate policy field "maxImageBytes"/);
    assert.equal(result.stdout, '');
  }
});

test('the artifact may be small and still fail after a required image path is removed', (t) => {
  const { policy, args } = cliFixture(t, listing(['a0 50 proc/boot/another-task']));
  writeFileSync(policy, JSON.stringify({ maxImageBytes: 2048, requiredPaths: ['/proc/boot/startup-task'] }));
  const result = spawnSync(process.execPath, [executable, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.passed, false);
  assert.deepEqual(report.requiredPaths, [{ path: '/proc/boot/startup-task', present: false }]);
});

test('a truncated candidate listing or missing SDK command is an input error, never a passing check', (t) => {
  const { policy, args } = cliFixture(t, 'Offset Size Name\na0 10 proc/boot/startup-task');
  writeFileSync(policy, '{"maxImageBytes":512}');
  const raw = spawnSync(process.execPath, [executable, ...args], { encoding: 'utf8' });
  assert.equal(raw.status, 2);
  assert.match(raw.stderr, /Candidate listing/);
  assert.equal(raw.stdout, '');
  const liveArgs = args.slice(0, args.indexOf('--listing'));
  const live = spawnSync(process.execPath, [executable, ...liveArgs, '--dumpifs', join(tmpdir(), 'missing-boot-budget-test-tool')], { encoding: 'utf8' });
  assert.equal(live.status, 2);
  assert.match(live.stderr, /dumpifs could not be found/);
});

test('the live-capture path calls the chosen executable with the candidate image and parses stdout', (t) => {
  const { policy, args } = cliFixture(t, 'unused in capture mode');
  const image = args[args.indexOf('--image') + 1];
  // Node acts as a portable dumpifs stand-in. Its only argument is the test artifact.
  const output = listing(['a0 30 proc/boot/startup-task']);
  writeFileSync(image, `process.stdout.write(${JSON.stringify(output)});`);
  writeFileSync(policy, '{"maxImageBytes":2048}');
  const liveArgs = args.slice(0, args.indexOf('--listing'));
  const result = spawnSync(process.execPath, [executable, ...liveArgs, '--dumpifs', process.execPath, '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.artifact.listingSource, 'dumpifs');
  assert.equal(report.changes[0].deltaBytes, 0x30 - 0x10);
});

test('reports link retargeting and type changes separately from listed file growth', () => {
  const baseline = { entries: [
    { path: '/grow', kind: 'file', sizeBytes: 10 },
    { path: '/link', kind: 'symlink', sizeBytes: 4, target: 'lib1' },
    { path: '/dir', kind: 'directory', sizeBytes: 0 },
  ] };
  const candidate = { entries: [
    { path: '/grow', kind: 'file', sizeBytes: 25 },
    { path: '/link', kind: 'symlink', sizeBytes: 10, target: '/proc/lib2' },
    { path: '/dir', kind: 'file', sizeBytes: 8 },
  ] };
  const report = checkBudget({ baseline, candidate, policy: { maxImageBytes: 100, requiredPaths: [] },
    artifact: { name: 'boot.ifs', sizeBytes: 101, baselineSizeBytes: 96 } });
  assert.equal(report.passed, false);
  assert.equal(report.artifact.headroomBytes, -1);
  assert.equal(report.artifact.deltaBytes, 5);
  assert.deepEqual(report.changes.map(({ change, deltaBytes }) => [change, deltaBytes]), [
    ['grown', 15], ['type-changed', 8], ['retargeted', 0],
  ]);
});

test('policy keys are compared after decoding escapes and only within the policy object', () => {
  const duplicate = '{"required\\u0050aths":["/boot"],"maxImageBytes":64,"requiredPaths" : []}';
  assert.throws(() => parsePolicy(duplicate), /Duplicate policy field "requiredPaths"/);
  assert.throws(() => parsePolicy('{"maxImageBytes":{"maxImageBytes":64}}'), /positive integer/);
  const path = '/config/"maxImageBytes":64';
  const policy = parsePolicy(`{"max\\u0049mageBytes":64,"requiredPaths":[${JSON.stringify(path)}]}`);
  assert.deepEqual(policy, { maxImageBytes: 64, requiredPaths: [path] });
});

test('rejects unknown policy keys, fractional limits, and noncanonical paths', () => {
  assert.throws(() => parsePolicy('{"maxImageBytes":64,"requiredPath":[]}'), /Unknown policy field/);
  assert.throws(() => parsePolicy('{"maxImageBytes":0.5}'), /positive integer/);
  assert.throws(() => parsePolicy('{"maxImageBytes":64,"requiredPaths":["/proc/../boot"]}'), /canonical/);
  assert.throws(() => parsePolicy('{"maxImageBytes":64,"requiredPaths":["/same","/same"]}'), /duplicates/);
});
