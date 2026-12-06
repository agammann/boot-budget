const heading = /^Offset[ \t]+Size[ \t]+Name$/;
const rowPattern = /^(?<offset>----|[\da-f]+)[ \t]+(?<size>----|[\da-f]+)[ \t]+(?<name>.+)$/i;
const imageHeader = /^Image-header(?:[ \t]+mountpoint=(?<mountpoint>.+))?$/;
const bootMetadata = /^(?:\*\.boot|startup\.\*|Startup-header(?:[ \t]+.*)?)$/;
const checksumLine = /^Checksums:[ \t]+image=(?:0x[\da-f]{1,8}|0)(?:[ \t]+startup=(?:0x[\da-f]{1,8}|0))?$/i;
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
    const device = deviceEntry.exec(name)?.groups;
    if (device) return { path: imagePath(device.path, fail) };
    const path = imagePath(name === 'Root-dirent' ? '/' : name, fail);
    return { path, kind: 'directory', sizeBytes: 0 };
  }
  if (!hasOffset && hasSize) {
    const separator = name.indexOf(' -> ');
    if (separator > 0 && separator + 4 < name.length) {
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

  for (const [index, rawLine] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const fail = (message) => { throw new Error(`dumpifs line ${index + 1}: ${message}`); };
    if (controlCharacters.test(rawLine)) fail('Unexpected control character.');
    const line = rawLine.trim();
    if (!line) continue;

    if (section === 'heading') {
      if (!heading.test(line)) fail('Expected the Offset Size Name heading from plain dumpifs output.');
      section = 'boot';
      continue;
    }
    if (section === 'complete') fail('Unexpected content after the checksum footer.');
    if (checksumLine.test(line)) {
      if (section !== 'entries') fail('Checksum footer precedes the image header or directory.');
      section = 'complete';
      continue;
    }

    const row = rowPattern.exec(line)?.groups;
    if (!row) fail('Expected an offset, hexadecimal size, and name.');
    const { offset, size, name } = row;
    const hasOffset = offset !== '----';
    const hasSize = size !== '----';
    if (hasOffset) bytesFromHex(offset, 'Offset', fail);
    const sizeBytes = hasSize ? bytesFromHex(size, 'Size', fail) : 0;

    if (section === 'boot') {
      const header = imageHeader.exec(name)?.groups;
      if (!hasOffset || !hasSize) fail('Expected hexadecimal boot metadata or the Image-header row.');
      if (header) {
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
      if (!hasOffset || !hasSize || name !== 'Image-directory') fail('Expected the Image-directory row.');
      section = 'entries';
      continue;
    }

    const entry = parseEntry({ hasOffset, hasSize, sizeBytes, name }, fail);
    if (seenPaths.has(entry.path)) fail('Duplicate image path.');
    seenPaths.add(entry.path);
    // Device rows have no file payload and are outside the filesystem inventory.
    if (entry.kind) entries.push(entry);
  }

  if (section !== 'complete') {
    throw new Error('Incomplete dumpifs output. Expected a full listing ending with its Checksums footer.');
  }
  return { entries, mountpoint };
}
