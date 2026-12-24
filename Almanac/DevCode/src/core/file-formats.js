const asciiLower = value => value.replace(/[A-Z]/g, letter => letter.toLowerCase());

export function fileSuffix(path) {
  const name = String(path ?? '').split(/[/\\]/).at(-1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1) : '';
}

export function extension(path) {
  return asciiLower(fileSuffix(path));
}
