export function imageDestination(src) {
  const variants = [src];
  try {
    const decoded = decodeURI(src);
    if (decoded !== src) variants.push(decoded);
  } catch { /* Keep the literal reference when it is not URI-encoded. */ }
  const alternatives = variants.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const prefix = String.raw`(?:!\[(?:\\.|[^\]\\\n])*\]\(\s*<?|^ {0,3}\[[^\]\n]+\]:\s*<?|<img\b[^>]*?\bsrc=["'])`;
  return new RegExp(`(${prefix})(?:${alternatives})(?=[>\\s)"'])`, 'gim');
}

// A published address is canonical even when the live editor still shows its local preview.
const localReference = /((?:!\[(?:\\.|[^\]\\\n])*\]\(\s*<?|^ {0,3}\[[^\]\n]+\]:\s*<?|<img\b[^>]*?\bsrc=["']))(almanac-images-[a-f0-9-]+\/[a-f0-9-]+\.[a-z0-9]+)(?=[>\s)"'])/gim;

export function rewriteImageLinks(text, links) {
  if (!links.size) return text;
  return text.replace(localReference, (match, prefix, ref) => links.has(ref) ? prefix + links.get(ref) : match);
}

export const rawImage = source => /^https:\/\/(?:raw\.githubusercontent\.com\/|github\.com\/[\w.-]+\/[\w.-]+\/raw\/)/i.test(source || '');
