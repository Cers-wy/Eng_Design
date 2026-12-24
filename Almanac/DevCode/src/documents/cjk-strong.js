// Lute treats punctuation next to a Han character as an invalid emphasis
// boundary. Supply punctuation on the other side only while parsing. Strip
// the temporary boundary before HTML reaches the editor, clipboard or storage.
const opening = /(\p{Script=Han})(\*{2,3})(?=[^*\s\p{L}\p{N}])/gu;
const closing = /([^*\s\\\p{L}\p{N}])(\*{2,3})(?=\p{Script=Han})/gu;
const irOpening = /(\p{Script=Han})(?=<span [^>]*data-type="strong"[^>]*><span [^>]*>\*\*<\/span><strong[^>]*>[^*\s\p{L}\p{N}])/gu;
const irClosing = /([^*\s\p{L}\p{N}]<\/strong><span [^>]*>\*\*<\/span><\/span>)(?=\p{Script=Han})/gu;

export function strongBoundaries(source, ir = false) {
  if (!source.includes('**')) return;
  let mark = '※⁂※';
  while (source.includes(mark) || source.includes(encodeURIComponent(mark))) mark += '※';
  let text = source.replace(opening, '$1' + mark + '$2').replace(closing, '$1$2' + mark);
  if (ir) text = text.replace(irOpening, '$1' + mark).replace(irClosing, '$1' + mark);
  if (text === source) return;
  return { text, restore: html => html.replaceAll(mark, '').replaceAll(encodeURIComponent(mark), '') };
}
