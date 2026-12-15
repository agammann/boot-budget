import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const kib = 1024;
const bundleOffset = 0xcf000;
const trailingBytes = 4 * kib;
const cli = fileURLToPath(new URL('../boot-budget.mjs', import.meta.url));
const variants = [
  { name: 'baseline', bundleBytes: 64 * kib },
  { name: 'oversized', bundleBytes: 448 * kib },
  { name: 'fixed', bundleBytes: 128 * kib },
];
const policy = {
  maxImageBytes: 1024 * kib,
  requiredPaths: ['/proc/boot/.script', '/proc/boot/procnto', '/etc/boot.conf'],
};

function syntheticListing(bundleBytes, imageBytes) {
  const bundleSize = bundleBytes.toString(16).padStart(8);
  const checksum = (0x24000000 + imageBytes).toString(16);
  return `   Offset     Size  Name
        0      100  Startup-header flags1=0x1 flags2=0 paddr_bias=0x80000000
      100     6200  startup.*
     6300       5c  Image-header mountpoint=/
     635c      2a4  Image-directory
     ----     ----  Root-dirent
     ----        9  dev/console -> /dev/ser1
     6600      400  etc/boot.conf
     6a00      200  proc/boot/.script
     7000    69000  proc/boot/procnto
    70000    58000  proc/boot/libc.so.6
    c8000     4000  proc/boot/launch-agent
    cc000     3000  proc/boot/startup-assets.bin
    cf000 ${bundleSize}  proc/boot/diagnostics.bundle
Checksums: image=0x${checksum} startup=0x1a17ab8f
`;
}

function artifactName(name) {
  return `${name}.synthetic.bin`;
}

function listingName(name) {
  return `${name}.synthetic.dumpifs.txt`;
}

async function prepareDemo(folder) {
  for (const { name, bundleBytes } of variants) {
    const imageBytes = bundleOffset + bundleBytes + trailingBytes;
    const artifact = Buffer.alloc(imageBytes);
    artifact.write('BOOT BUDGET DEMO - SYNTHETIC STAND-IN\n');
    artifact.fill(0x49, bundleOffset, bundleOffset + bundleBytes);
    await writeFile(join(folder, artifactName(name)), artifact, { flag: 'wx' });
    await writeFile(join(folder, listingName(name)), syntheticListing(bundleBytes, imageBytes), { flag: 'wx' });
  }
  await writeFile(join(folder, 'boot-budget.json'), `${JSON.stringify(policy, null, 2)}\n`, { flag: 'wx' });
}

function runCheck(folder, name, expectedExit) {
  const args = [
    'check',
    '--baseline', listingName('baseline'),
    '--baseline-image', artifactName('baseline'),
    '--image', artifactName(name),
    '--listing', listingName(name),
    '--policy', 'boot-budget.json',
  ];
  const run = spawnSync(process.execPath, [cli, ...args], { cwd: folder, stdio: 'inherit' });
  if (run.error) throw run.error;
  if (run.status !== expectedExit) {
    throw new Error(`Expected exit ${expectedExit} for ${name}; received ${run.signal ?? run.status}.`);
  }
  console.log(`Verified CI exit ${run.status}.`);
}

async function cleanup(folder) {
  for (const { name } of variants) {
    await rm(join(folder, artifactName(name)), { force: true });
    await rm(join(folder, listingName(name)), { force: true });
  }
  await rm(join(folder, 'boot-budget.json'), { force: true });
  await rmdir(folder);
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node demo/run.mjs [--keep <new-directory>]');
    return;
  }
  const keep = args.length === 2 && args[0] === '--keep' && args[1].length > 0;
  if (args.length !== 0 && !keep) {
    throw new Error('Usage: node demo/run.mjs [--keep <new-directory>].');
  }

  const folder = keep ? resolve(args[1]) : await mkdtemp(join(tmpdir(), 'boot-budget-demo-'));
  if (keep) await mkdir(folder);
  try {
    await prepareDemo(folder);
    console.log('BOOT BUDGET DEMO  /  Synthetic QNX-format listings and artifact stand-ins');
    console.log('Baseline: 896 KiB. Maximum image: 1 MiB.');
    console.log('\n1. Candidate build ships the full diagnostics bundle');
    runCheck(folder, 'oversized', 1);
    console.log('\n2. Rebuild replaces it with the smaller boot-time diagnostics bundle');
    runCheck(folder, 'fixed', 0);
    console.log('Copy the CI command at https://github.com/agammann/boot-budget/blob/main/README.md#check-a-saved-listing-in-ci');
    if (keep) console.log(`\nSaved the demo artifacts and policy in ${folder}`);
  } finally {
    if (!keep) await cleanup(folder);
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(`Demo error: ${error.message}`);
  process.exitCode = 2;
}
