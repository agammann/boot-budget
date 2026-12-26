const heading = /^Offset[ \t]+Size[ \t]+(?:(?<entryColumn>Entry)[ \t]+)?Name$/;
const legacyRow = /^(?<offset>----|[\da-f]+)[ \t]+(?<size>----|[\da-f]+)[ \t]+(?<name>.+)$/i;
const sdkRow = /^(?<offset>----|[\da-f]+)[ \t]+(?<size>----|[\da-f]+)[ \t]+(?<entry>----|[\da-f]+)[ \t]+(?<name>.+)$/i;
const imageHeader = /^Image-header(?:[ \t]+mountpoint=(?<mountpoint>.+))?$/;
const bootMetadata = /^(?:\*\.boot|startup\.\*|Startup-header(?:[ \t]+.*)?)$/;
const legacyChecksum = /^Checksums:[ \t]+image=(?:0x[\da-f]{1,8}|0)(?:[ \t]+startup=(?:0x[\da-f]{1,8}|0))?$/i;
const sdkFooter = [
  { label: 'Image SHA512', pattern: /^Image SHA512=[\da-f]{128}$/i },
  { label: 'Image cksum', pattern: /^Image cksum=(?:0x[\da-f]{1,8}|0)$/i },
  { label: 'Startup SHA512', pattern: /^Startup SHA512=[\da-f]{128}$/i },
  { label: 'Startup cksum', pattern: /^Startup cksum=(?:0x[\da-f]{1,8}|0)$/i },
];
const deviceEntry = /^(?<path>.+) dev=-?\d+ rdev=-?\d+$/;
const controlCharacters = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029]/;

function bytesFromHex(token, type, fail) {
  const bytes = Number.parseInt(token, 16);
  if (!Number.isSafeInteger(bytes)) fail(`${type} is outside the supported byte range.`);
  return bytes;
}

function imagePath(name, fail) {
  if (!name || name.includes('\t')) fail('Invalid image path.');
  return `/${name.replace(/^\/+/, '')}`;
}

function parseEntry({ hasOffset, hasSize, sizeBytes, name }, fail) {
  if (hasOffset && hasSize) {
    const path = imagePath(name, fail);
    if (path === '/') fail('The root image path must be a directory.');
    return { path, kind: 'file', sizeBytes };
  }
  if (!hasOffset && !hasSize) {
    const metadata = name.trimEnd();
    const device = deviceEntry.exec(metadata)?.groups;
    if (device) return { path: imagePath(device.path, fail) };
    const path = imagePath(metadata === 'Root-dirent' ? '/' : name, fail);
    return { path, kind: 'directory', sizeBytes: 0 };
  }
  if (!hasOffset && hasSize) {
    const separator = name.indexOf(' -> ');
    if (separator > 0 && separator + 4 < name.trimEnd().length) {
      const path = imagePath(name.slice(0, separator), fail);
      const target = name.slice(separator + 4);
      if (path === '/' || target.includes('\t')) fail('Invalid image symlink.');
      return { path, kind: 'symlink', sizeBytes, target };
    }
  }
  fail('Invalid file, directory, or symlink row.');
}

/** Parse a complete, unfiltered `dumpifs <image>` text listing. */
export function parseDumpifs(text) {
  if (typeof text !== 'string') throw new TypeError('Expected dumpifs output as text.');

  const entries = [];
  const seenPaths = new Set();
  const seenBootMetadata = new Set();
  let mountpoint = null;
  let section = 'heading';
  let rowPattern = legacyRow;
  let footerIndex = 0;

  for (const [index, rawLine] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const fail = (message) => { throw new Error(`dumpifs line ${index + 1}: ${message}`); };
    if (controlCharacters.test(rawLine)) fail('Unexpected control character.');
    const line = rawLine.trim();
    if (!line) continue;

    if (section === 'heading') {
      const columns = heading.exec(line)?.groups;
      if (!columns) fail('Expected the Offset Size [Entry] Name heading from plain dumpifs output.');
      if (columns.entryColumn) rowPattern = sdkRow;
      section = 'boot';
      continue;
    }
    if (section === 'complete') fail('Unexpected content after the checksum footer.');
    if (section === 'footer') {
      const expected = sdkFooter[footerIndex];
      if (!expected.pattern.test(line)) fail(`Expected a valid ${expected.label} footer line.`);
      footerIndex++;
      if (footerIndex === (seenBootMetadata.size > 0 ? sdkFooter.length : 2)) section = 'complete';
      continue;
    }
    if (rowPattern === legacyRow && legacyChecksum.test(line)) {
      if (section !== 'entries') fail('Checksum footer precedes the image header or directory.');
      section = 'complete';
      continue;
    }

    // Name is the final column. Ignore padding on metadata but keep the full entry text.
    const row = rowPattern.exec(rawLine.trimStart())?.groups;
    const name = row?.name.trimEnd();
    if (!name) fail('Expected offset, hexadecimal size, and name columns for this dumpifs format.');
    const { offset, size, entry: address } = row;
    const hasOffset = offset !== '----';
    const hasSize = size !== '----';
    const sizeBytes = hasSize ? bytesFromHex(size, 'Size', fail) : 0;
    const hasAddress = address !== undefined && address !== '----';
    if (hasAddress && (!hasOffset || !hasSize)) fail('An entry address requires a numeric offset and size.');

    if (section === 'boot') {
      const header = imageHeader.exec(name)?.groups;
      if (!hasOffset || !hasSize) fail('Expected hexadecimal boot metadata or the Image-header row.');
      if (header) {
        if (hasAddress) fail('Image-header cannot have an entry address.');
        mountpoint = header.mountpoint ?? null;
        section = 'directory';
      } else {
        if (!bootMetadata.test(name)) fail('Expected boot metadata or the Image-header row.');
        const key = name.split(/[ \t]/, 1)[0];
        if (seenBootMetadata.has(key)) fail('Duplicate boot metadata row.');
        seenBootMetadata.add(key);
      }
      continue;
    }
    if (section === 'directory') {
      if (!hasOffset || !hasSize || hasAddress || name !== 'Image-directory') fail('Expected the Image-directory row.');
      section = 'entries';
      continue;
    }
    if (rowPattern === sdkRow && name === 'Image-trailer') {
      if (!hasOffset || !hasSize || hasAddress) fail('Invalid Image-trailer row.');
      section = 'footer';
      continue;
    }

    const entry = parseEntry({ hasOffset, hasSize, sizeBytes, name: row.name }, fail);
    if (seenPaths.has(entry.path)) fail('Duplicate image path.');
    seenPaths.add(entry.path);
    // Device rows have no file payload and are outside the filesystem inventory.
    if (entry.kind) entries.push(entry);
  }

  if (section !== 'complete') {
    throw new Error('Incomplete dumpifs output. Expected a full listing ending with its checksum footer.');
  }
  return { entries, mountpoint };
}
