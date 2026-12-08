export function releaseCanvas(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

export function replacePreview(container, ...content) {
  for (const canvas of container.querySelectorAll('canvas')) releaseCanvas(canvas);
  for (const img of container.querySelectorAll('img')) { img.src = ''; img.removeAttribute('src'); }
  container.replaceChildren(...content);
}
