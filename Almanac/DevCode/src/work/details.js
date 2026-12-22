import DOMPurify from 'dompurify';

const plainParagraph = /^<p>([^<&]*)(?:<\/p>)?$/i;
const markup = /<[!/?a-z]|&(?:#\w+|[a-z]+);/i;
const normalize = text => (text ?? '').replace(/\s+/g, ' ').trim();

export function sanitizeDetails(value) {
  return DOMPurify.sanitize(value ?? '');
}

export function detailText(value) {
  if (!value) return '';
  const paragraph = value.match(plainParagraph);
  if (paragraph) return normalize(paragraph[1]);
  if (!markup.test(value)) return normalize(value);
  return normalize(DOMPurify.sanitize(value, { RETURN_DOM: true }).textContent);
}
