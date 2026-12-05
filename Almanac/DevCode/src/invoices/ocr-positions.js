export function localOcrPositions(blocks, pageHeight) {
  return (blocks ?? []).flatMap(block => (block.paragraphs ?? []).flatMap(paragraph =>
    (paragraph.lines ?? []).flatMap(line => (line.words ?? []).map(({ text, bbox }) => ({
      text, x: bbox.x0, y: pageHeight - (bbox.y0 + bbox.y1) / 2, height: bbox.y1 - bbox.y0,
    })).filter(item => item.height > 0 && item.text?.trim()))));
}
