import { fileSuffix } from '../core/file-formats.js';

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

// Only collect paths for review. Reading an arbitrary path supplied by a
// Markdown file requires explicit approval, even when a host is configured.
export function externalImagePath(src) {
  try {
    const path = decodeURIComponent(src);
    const absolute = (path.startsWith('/') && !path.startsWith('//')) || /^[a-z]:[\\/]/i.test(path);
    if (absolute && !/[\x00-\x1f]/.test(path) && !path.split(/[\\/]/).includes('..')) return path;
  } catch { /* Invalid URL escape. */ }
  return null;
}

export async function stageReferencedImages(record, references, read) {
  const pending = new Map();
  let markdown = record.markdown;
  let total = 0, missing = 0;
  for (const { src, path, asset } of references) {
    const destination = imageDestination(src);
    if (!destination.test(markdown)) continue;
    try {
      const data = await read(path, asset);
      if (!data.length || total + data.length > 48 * 1024 * 1024) throw Error('图片大小超限');
      const name = asset || crypto.randomUUID() + '.' + fileSuffix(src);
      const local = 'almanac-images-' + record.id + '/' + name;
      markdown = markdown.replace(destination, (_, prefix) => prefix + local);
      total += data.length;
      pending.set(name, data);
    } catch { missing++; }
  }
  return { markdown, pending, missing };
}
