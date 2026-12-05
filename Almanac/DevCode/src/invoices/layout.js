// Adapted from Space InvoiceLayout. Geometry stays independent of the PDF renderer.
const pt = 72 / 25.4;
const minimum = 10 * pt;

export const defaultLayout = () => ({
  direction: 'portrait', perPage: 2, top: 10, right: 10, bottom: 10, left: 10,
  gap: 10, autoGap: true, cut: true, attachments: false, copies: false, order: 'default',
});

export function arrange(invoices, attachments, settings) {
  const landscape = settings.direction === 'landscape';
  const capacity = settings.copies ? 2 : Number(settings.perPage);
  const columns = capacity === 4 ? 2 : landscape ? capacity : 1;
  const rows = Math.ceil(capacity / columns);
  const [width, height] = (landscape ? [297, 210] : [210, 297]).map(value => value * pt);
  const dimensions = ['top', 'right', 'bottom', 'left', 'gap'].map(key => {
    const value = settings.autoGap && key === 'gap' ? 10 : settings[key];
    return String(value).trim() === '' ? NaN : Number(value) * pt;
  });
  const [top, right, bottom, left, gap] = dimensions;
  const usableWidth = width - left - right;
  const usableHeight = height - top - bottom;
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 4) throw new Error('请选择每页 1 至 4 张');
  if (dimensions.some(value => !Number.isFinite(value) || value < 0) ||
      usableWidth < minimum || usableHeight < minimum) throw new Error('请输入有效边距与票间距，至少保留 10 × 10 mm 排版空间');
  const slotWidth = (usableWidth - (columns - 1) * gap) / columns;
  const slotHeight = (usableHeight - (rows - 1) * gap) / rows;
  if (slotWidth < minimum || slotHeight < minimum) throw new Error('边距或票间距过大，纸张无法容纳当前张数');

  function fit(source, cellWidth, cellHeight) {
    if (![source.width, source.height].every(value => Number.isFinite(value) && value > 0)) {
      throw new Error('发票页面尺寸无效');
    }
    const scale = Math.min(cellWidth / source.width, cellHeight / source.height);
    return { source, scale, width: source.width * scale, height: source.height * scale };
  }

  function sheet(sources) {
    const placements = sources.map(source => fit(source, slotWidth, slotHeight));
    const rowHeights = [];
    placements.forEach((placement, i) => {
      const row = Math.floor(i / columns);
      rowHeights[row] = Math.max(rowHeights[row] || 0, placement.height);
    });
    const totalHeight = rowHeights.reduce((total, value) => total + value, 0);
    const spacing = settings.autoGap && rowHeights.length > 1 ?
      Math.max(gap, (usableHeight - totalHeight) / (rowHeights.length - 1)) : gap;
    const lines = [];
    let cursor = height - top;
    rowHeights.forEach((rowHeight, row) => {
      placements.slice(row * columns, (row + 1) * columns).forEach((placement, column) => {
        placement.x = left + column * (slotWidth + gap) + (slotWidth - placement.width) / 2;
        placement.y = cursor - placement.height;
      });
      cursor -= rowHeight;
      if ((settings.cut || settings.copies) && row < rowHeights.length - 1) {
        lines.push([left, cursor - spacing / 2, width - right, cursor - spacing / 2]);
      }
      cursor -= spacing;
    });
    if (settings.cut || settings.copies) {
      for (let column = 1; column < Math.min(columns, sources.length); column++) {
        const x = left + column * (slotWidth + gap) - gap / 2;
        lines.push([x, bottom, x, height - top]);
      }
    }
    return { width, height, placements, lines };
  }

  const tickets = settings.copies ? invoices.flatMap(source => [source, source]) : invoices;
  const sheets = [];
  for (let i = 0; i < tickets.length; i += capacity) sheets.push(sheet(tickets.slice(i, i + capacity)));
  for (const attachment of attachments) {
    const placement = fit(attachment, usableWidth, usableHeight);
    placement.x = left + (usableWidth - placement.width) / 2;
    placement.y = bottom + (usableHeight - placement.height) / 2;
    sheets.push({ width, height, placements: [placement], lines: [] });
  }
  return sheets;
}
