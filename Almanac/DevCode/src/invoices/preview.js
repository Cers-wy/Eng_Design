export function releaseCanvas(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

export function replacePreview(container, ...content) {
  for (const canvas of container.querySelectorAll('canvas')) releaseCanvas(canvas);
  container.replaceChildren(...content);
}
