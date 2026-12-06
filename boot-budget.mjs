#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { TextDecoder } from 'node:util';
import { checkBudget, parsePolicy, renderBudget } from './lib/budget.mjs';
import { parseDumpifs } from './lib/dumpifs.mjs';

const required = ['--baseline', '--image', '--policy'];
const valueOptions = new Set([...required, '--baseline-image', '--listing', '--dumpifs']);
const listingLimit = 64 * 1024 * 1024;
const policyLimit = 1024 * 1024;
const usage = `Boot Budget checks QNX 8.0 boot-image size and required paths.

Usage:
  node boot-budget.mjs check --baseline BASELINE.txt --image CANDIDATE.ifs --policy POLICY.json [options]

Options:
  --baseline-image FILE   Show the stored-byte change from a baseline artifact
  --listing FILE          Use a saved default dumpifs listing for the candidate
  --dumpifs FILE          Select the dumpifs executable for live capture
  --json                  Emit a versioned JSON report
  --help                  Show this help

Exit status: 0 pass, 1 policy failure, 2 input or capture error.
`;

function parseArguments(args) {
  if (args[0] !== 'check') throw new Error('Expected the check command. Run with --help for usage.');
  const options = new Map();
  for (let i = 1; i < args.length; i++) {
    const name = args[i];
    if (options.has(name)) throw new Error(`Duplicate option ${name}.`);
    if (name === '--json') {
      options.set(name, true);
    } else if (valueOptions.has(name)) {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error(`${name} requires a path.`);
      options.set(name, value);
    } else {
      throw new Error(`Unknown option ${name}.`);
    }
  }
  for (const option of required) if (!options.has(option)) throw new Error(`Missing ${option}.`);
  if (options.has('--listing') && options.has('--dumpifs')) throw new Error('Use either --listing or --dumpifs.');
  return options;
}

function artifactStat(file, role) {
  let info;
  try {
    info = statSync(file);
  } catch (error) {
    throw new Error(`${role} ${JSON.stringify(file)} could not be opened (${error.code ?? error.message}).`);
  }
  if (!info.isFile() || !Number.isSafeInteger(info.size)) throw new Error(`${role} must be a regular file of measurable size.`);
  return info;
}

function decodeText(bytes) {
  let encoding = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  return new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(/^\uFEFF/u, '');
}

function loadText(file, role, limit) {
  const info = artifactStat(file, role);
  if (info.size > limit) throw new Error(`${role} exceeds the ${limit}-byte input limit.`);
  try {
    return decodeText(readFileSync(file));
  } catch (error) {
    throw new Error(`${role} could not be read as UTF-8 or BOM-marked UTF-16: ${error.message}`);
  }
}

function captureListing(executable, imagePath) {
  const result = spawnSync(executable, [imagePath], {
    maxBuffer: listingLimit,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
    windowsHide: true,
  });
  if (result.error?.code === 'ENOENT') {
    throw new Error('dumpifs could not be found. Initialize QNX SDP 8.0, use --dumpifs, or provide --listing.');
  }
  if (result.error) throw new Error(`dumpifs could not finish (${result.error.code ?? result.error.message}).`);
  if (result.status !== 0) {
    const details = (result.stderr.length ? result.stderr : result.stdout).toString('utf8').trim().slice(0, 600);
    throw new Error(`dumpifs failed (${result.status ?? result.signal}).${details ? ` ${details}` : ''}`);
  }
  return decodeText(result.stdout);
}

function readListing(text, role) {
  try {
    return parseDumpifs(text);
  } catch (error) {
    throw new Error(`${role}: ${error.message}`);
  }
}

function main(args) {
  const globalHelp = args.length === 1 && ['--help', '-h'].includes(args[0]);
  const checkHelp = args.length === 2 && args[0] === 'check' && args[1] === '--help';
  if (globalHelp || checkHelp) {
    process.stdout.write(usage);
    return 0;
  }

  const options = parseArguments(args);
  const policy = parsePolicy(loadText(options.get('--policy'), 'Policy', policyLimit));
  const baseline = readListing(loadText(options.get('--baseline'), 'Baseline listing', listingLimit), 'Baseline listing');
  const image = resolve(options.get('--image'));
  const previous = artifactStat(image, 'Image');
  if (previous.size === 0) throw new Error('Image is empty.');
  const listing = options.get('--listing');
  const raw = listing
    ? loadText(listing, 'Candidate listing', listingLimit)
    : captureListing(options.get('--dumpifs') ?? (process.platform === 'win32' ? 'dumpifs.exe' : 'dumpifs'), image);
  const current = artifactStat(image, 'Image');
  if (['size', 'mtimeMs', 'dev', 'ino'].some((key) => current[key] !== previous[key])) {
    throw new Error('Image changed during the check. Check an immutable build artifact.');
  }
  const candidate = readListing(raw, 'Candidate listing');
  const baselineImage = options.get('--baseline-image');
  const baselineSizeBytes = baselineImage ? artifactStat(baselineImage, 'Baseline image').size : null;
  if (baselineSizeBytes === 0) throw new Error('Baseline image is empty.');
  const report = checkBudget({ baseline, candidate, policy, artifact: {
    name: basename(image), sizeBytes: current.size, baselineSizeBytes, listingSource: listing ? 'saved' : 'dumpifs',
  } });
  process.stdout.write(options.has('--json') ? JSON.stringify(report, null, 2) + '\n' : renderBudget(report));
  return report.passed ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`Boot Budget: ${error.message.replace(/\u001b/gu, '?')}\n`);
  process.exitCode = 2;
}
