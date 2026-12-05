// All samples are equally spaced. Limit tangents to the direction of each
// interval so the curve cannot suggest a peak or dip between real samples.
export function trendPath(values, max, { width = 320, bottom = 113, height = 96 } = {}) {
  if (!values.length) return '';
  const y = values.map(value => bottom - value / max * height);
  const step = width / Math.max(1, y.length - 1);
  const delta = y.slice(1).map((end, i) => end - y[i]);
  const tangent = y.map((_, i) => {
    if (i === 0) return delta[0] ?? 0;
    if (i === y.length - 1) return delta.at(-1);
    const left = delta[i - 1], right = delta[i];
    return left * right > 0 ? 2 * left * right / (left + right) : 0;
  });
  const format = value => Number(value.toFixed(4));
  let path = 'M0 ' + format(y[0]);
  for (let i = 1; i < y.length; i++) {
    const a = (i - 1) * step, b = i * step;
    const points = [a + step / 3, y[i - 1] + tangent[i - 1] / 3,
      b - step / 3, y[i] - tangent[i] / 3, b, y[i]];
    path += ' C' + points.map(format).join(' ');
  }
  return path;
}
