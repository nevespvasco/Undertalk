// A change of look that grows from where you clicked, as a circle that is slow at first and then fast (View Transitions
// API). The new look is the real page, revealed through the circle. Where the API is missing, or the user asked for
// reduced motion, the change is instant. Used for the theme (swapTheme) and for Studio <-> Insights (circleReveal).

export const circleRadius = (x, y, w, h) => Math.hypot(Math.max(x, w - x), Math.max(y, h - y));

// the middle of the control that was clicked; with none (a keyboard command), the middle of the window
export function centreOf(el) {
  if (!el) return { x: innerWidth / 2, y: innerHeight / 2 };
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

// update(): does the change and resolves when the new look is on the page. Its failure reaches the caller.
export async function circleReveal({ x, y }, update) {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return update();
  const vt = document.startViewTransition(update);
  vt.ready.then(() => {
    const r = circleRadius(x, y, innerWidth, innerHeight);
    document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 600, easing: 'cubic-bezier(.7, 0, .84, 0)', pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => {});
  return vt.updateCallbackDone;
}

const resolvesDark = (theme) => theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);

// a theme that looks the same as the one on screen (System -> Light on a light OS) changes without the circle
export function swapTheme(nextTheme, origin, update) {
  if (resolvesDark(document.documentElement.dataset.theme) === resolvesDark(nextTheme)) return Promise.resolve().then(update);
  return circleReveal(origin, update);
}
