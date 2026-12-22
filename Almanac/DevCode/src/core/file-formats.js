const PREFIX = 'eng';
const asciiLower = value => value.replace(/[A-Z]/g, letter => letter.toLowerCase());

export function rawExtension(path) {
  const name = String(path ?? '').split(/[/\\]/).at(-1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? asciiLower(name.slice(dot + 1)) : '';
}

function decodeExtension(raw) {
  return raw.startsWith(PREFIX) && raw.length > PREFIX.length ? raw.slice(PREFIX.length) : raw;
}

// Every extension is supported by the mapping; the eng prefix is reserved.
export function extension(path) {
  return decodeExtension(rawExtension(path));
}

export function compatibleExtensions(extensions) {
  return [...new Set(extensions.flatMap(ext => {
    const standard = decodeExtension(asciiLower(ext));
    return standard ? [standard, PREFIX + standard] : [];
  }))];
}

// Imported aliases use their standard filename in managed storage and exports.
export function standardName(path) {
  const raw = rawExtension(path), standard = extension(path);
  return raw === standard ? path : path.slice(0, -raw.length) + standard;
}
