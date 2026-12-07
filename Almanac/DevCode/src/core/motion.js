const reducedMotion = typeof matchMedia === 'function'
  ? matchMedia('(prefers-reduced-motion: reduce)')
  : { matches: false };
const easeOut = 'cubic-bezier(.22, 1, .36, 1)';

export function dialogMotion(dialog, origin, slide = false) {
  if (reducedMotion.matches || (!slide && !origin?.isConnected)) return;
  let originFrame = { transform: 'translateX(100%)', opacity: 1 };
  if (!slide) {
    const source = origin.getBoundingClientRect();
    const target = dialog.getBoundingClientRect();
    if (!source.width || !source.height || !target.width || !target.height) return;
    const scale = Math.min(.86, Math.max(.12, source.width / target.width, source.height / target.height));
    const x = source.left + source.width / 2 - (target.left + target.width / 2);
    const y = source.top + source.height / 2 - (target.top + target.height / 2);
    originFrame = { transform: `translate(${x}px, ${y}px) scale(${scale})`, opacity: .2 };
  }
  const openFrame = { transform: 'translate(0px, 0px) scale(1)', opacity: 1 };
  const opening = dialog.animate([originFrame, openFrame], { duration: 280, easing: easeOut });
  return {
    cancel: () => opening.cancel(),
    close() {
      if (reducedMotion.matches) {
        opening.cancel();
        return;
      }
      const { transform, opacity } = getComputedStyle(dialog);
      opening.cancel();
      return dialog.animate([{ transform, opacity }, originFrame], {
        duration: 220, easing: 'cubic-bezier(.32, .72, 0, 1)', fill: 'forwards',
      });
    },
  };
}
