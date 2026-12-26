import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDumpifs } from '../lib/dumpifs.mjs';

const bootListing = [
  '   Offset     Size  Name',
  '        0       60  *.boot',
  '       60      100  Startup-header flags1=0x1 flags2=0 paddr_bias=0',
  '      160      200  startup.*',
  '      360       58  Image-header mountpoint=/',
  '      3b8      160  Image-directory',
  '     ----     ----  Root-dirent',
  '     ----     ----  proc/boot',
  '     ----     ----  dev/health dev=5 rdev=8',
  '      518       a4  proc/boot/init.app',
  '      5bc       20  proc/boot/main config',
  '     ----        9  config/latest -> ../stable',
  '     ----       13  bin/start -> /proc/boot/init.app',
  'Checksums: image=0x12abcd34 startup=0x65f0e5',
].join('\n');

test('reads a boot listing with hex sizes, directories, files, and both kinds of symlink target', () => {
  assert.deepEqual(parseDumpifs(bootListing), {
    mountpoint: '/',
    entries: [
      { path: '/', kind: 'directory', sizeBytes: 0 },
      { path: '/proc/boot', kind: 'directory', sizeBytes: 0 },
      { path: '/proc/boot/init.app', kind: 'file', sizeBytes: 164 },
      { path: '/proc/boot/main config', kind: 'file', sizeBytes: 32 },
      { path: '/config/latest', kind: 'symlink', sizeBytes: 9, target: '../stable' },
      { path: '/bin/start', kind: 'symlink', sizeBytes: 19, target: '/proc/boot/init.app' },
    ],
  });
});

test('reads a non-bootable filesystem with CRLF and an optional UTF-8 BOM', () => {
  const listing = '\uFEFFOffset\tSize Name\r\n'
    + '0 58 Image-header\r\n58 80 Image-directory\r\n---- ---- /\r\n'
    + 'd8 20 //etc/Empty -> File\r\nChecksums: image=0\r\n';
  assert.deepEqual(parseDumpifs(listing), {
    mountpoint: null,
    entries: [
      { path: '/', kind: 'directory', sizeBytes: 0 },
      { path: '/etc/Empty -> File', kind: 'file', sizeBytes: 32 },
    ],
  });
});

test('rejects a truncated or reordered listing', () => {
  assert.throws(() => parseDumpifs(bootListing.split('\n').slice(0, -1).join('\n')), /Incomplete.*checksum/);
  assert.throws(() => parseDumpifs(bootListing.replace('      3b8      160  Image-directory\n', '')), /line 6:.*Image-directory/);
  assert.throws(() => parseDumpifs(`${bootListing}\n${bootListing}`), /line 15:.*after the checksum/);
});

test('rejects malformed entries, control characters, duplicates, and unsafe byte sizes', () => {
  const entry = '      518       a4  proc/boot/init.app';
  assert.throws(() => parseDumpifs(bootListing.replace(entry, '    ----  ab  broken-link')), /line 10:.*symlink/);
  assert.throws(() => parseDumpifs(bootListing.replace(entry, '    f00       G11  proc/boot/init.app')), /line 10:.*hexadecimal/);
  assert.throws(() => parseDumpifs(bootListing.replace(entry, '    518  20000000000000  proc/boot/init.app')), /line 10:.*byte range/);
  assert.throws(() => parseDumpifs(bootListing.replace(entry, `${entry}\0`)), /line 10:.*control character/);
  assert.throws(() => parseDumpifs(bootListing.replace(entry, `${entry}\n    800   45 /proc/boot/init.app`)), /line 11:.*Duplicate/);
});

test('requires plain dumpifs table output without a prompt or verbose sections', () => {
  assert.throws(() => parseDumpifs(`$ dumpifs release.ifs\n${bootListing}`), /line 1:.*heading/);
  assert.throws(() => parseDumpifs(bootListing.replace('      160      200  startup.*', 'preboot_size=0x20')), /line 4:.*Expected/);
});

const sdkListing = [
  '  Offset     Size    Entry Name',
  '       0       5c     ---- Image-header mountpoint=/firmware',
  '      5c       80     ---- Image-directory',
  '    ----     ----     ---- Root-dirent',
  '      dc       2b     ---- etc/boot config',
  '    ----       10     ---- bin/bootcfg -> /etc/boot config',
  '     108       44     ---- Image-trailer',
  `Image SHA512=${'a2'.repeat(64)}`,
  'Image cksum=0x8032c8ef',
];

const sdkBootListing = [
  sdkListing[0],
  '       0      200        0 *.boot',
  '     200      100     ---- Startup-header flags1=0x21 flags2=0 paddr_bias=0',
  '     300      540 ffff800000000300 startup.*',
  ...sdkListing.slice(1),
  `Startup SHA512=${'bf'.repeat(64)}`,
  'Startup cksum=0x4433215b',
];

test('reads the SDK default data-only and bootable listing formats', () => {
  const expected = {
    mountpoint: '/firmware',
    entries: [
      { path: '/', kind: 'directory', sizeBytes: 0 },
      { path: '/etc/boot config', kind: 'file', sizeBytes: 43 },
      { path: '/bin/bootcfg', kind: 'symlink', sizeBytes: 16, target: '/etc/boot config' },
    ],
  };
  assert.deepEqual(parseDumpifs(sdkListing.join('\n')), expected);
  assert.deepEqual(parseDumpifs(sdkBootListing.join('\n')), expected);
});

test('preserves trailing filename whitespace in SDK rows while ignoring metadata padding', () => {
  const listing = sdkListing.map((line) => line + '  ');
  listing.splice(4, 2, '   ---- ---- ---- etc  ', '     dc 13 ---- etc/boot.conf', '     f0 13 ---- etc/boot.conf\u00a0');
  const { entries, mountpoint } = parseDumpifs(listing.join('\r\n'));
  assert.equal(mountpoint, '/firmware');
  assert.deepEqual(entries.map(({ path }) => path), ['/', '/etc  ', '/etc/boot.conf', '/etc/boot.conf\u00a0']);
});

test('requires the SDK trailer and each relevant checksum record in order', () => {
  assert.throws(() => parseDumpifs(sdkListing.slice(0, -1).join('\n')), /Incomplete.*checksum/);
  assert.throws(() => parseDumpifs(sdkBootListing.slice(0, -2).join('\n')), /Incomplete.*checksum/);
  assert.throws(() => parseDumpifs(sdkListing.toSpliced(6, 1).join('\n')), /line 7:/);
  assert.throws(() => parseDumpifs(sdkListing.toSpliced(7, 1, 'Image SHA512=aabb').join('\n')), /line 8:.*Image SHA512/);
  assert.throws(() => parseDumpifs(sdkListing.toSpliced(7, 2, sdkListing[8], sdkListing[7]).join('\n')), /line 8:.*Image SHA512/);
  assert.throws(() => parseDumpifs(sdkListing.toSpliced(4, 1, 'dc 2b G20 etc/config').join('\n')), /line 5:.*columns/);
  assert.throws(() => parseDumpifs(sdkListing.toSpliced(5, 1, '---- 10 810 bin/bootcfg -> x').join('\n')), /line 6:.*entry address/);
});
