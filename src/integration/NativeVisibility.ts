const MODAL = '[role="dialog"][aria-modal="true"]';

export function isHiddenNativeRegion(element: HTMLElement): boolean {
  if (element.closest('.gtt-root, [hidden], [inert]')) return true;
  const masked = element.closest('[aria-hidden="true"]');
  if (!masked) return false;

  // Google masks the entire Tasks page for screen readers while Create is
  // open in a sibling overlay. Keep the UI mounted without changing ARIA.
  // A separately masked drawer or board is still an inactive view.
  if (!masked.querySelector('nav, [role="navigation"]')) return true;
  for (const sibling of masked.parentElement?.children ?? []) {
    if (sibling === masked) continue;
    const modal = sibling.matches(MODAL) ? sibling : sibling.querySelector(MODAL);
    if (modal?.checkVisibility({ checkVisibilityCSS: true })) return false;
  }
  return true;
}

export function isVisibleBoardPart(element: HTMLElement): boolean {
  return !isHiddenNativeRegion(element) && element.checkVisibility({ checkVisibilityCSS: true });
}
