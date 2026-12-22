const RETAIN_MS = 1200;
const MAX_CARDS = 160;

export function taskBoardCache() {
  let cached;
  let eviction;

  return {
    render(canvas, markup, signature) {
      clearTimeout(eviction);
      eviction = undefined;
      if (cached?.signature === signature) {
        if (canvas.firstElementChild !== cached.node) canvas.replaceChildren(cached.node);
        return;
      }
      canvas.innerHTML = markup;
      const node = canvas.firstElementChild;
      cached = node && node.querySelectorAll('.work-card').length <= MAX_CARDS
        ? { signature, node } : undefined;
    },
    leave() {
      if (!cached || eviction !== undefined) return;
      eviction = setTimeout(() => {
        cached = eviction = undefined;
      }, RETAIN_MS);
    },
  };
}
