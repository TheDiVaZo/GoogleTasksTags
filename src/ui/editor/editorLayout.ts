/** Measure the same single-column layout each time, even when the current grid fits. */
export function fitEditorLayout(dialog: HTMLDialogElement, body: HTMLElement, resizeFields: () => void): void {
  const canWiden = window.matchMedia('(min-width: 1024px)');
  let frame = 0;
  const fit = () => {
    frame = 0;
    if (!dialog.open) return;
    dialog.classList.remove('gtt-editor-wide', 'gtt-editor-compact');
    resizeFields();
    if (!canWiden.matches || body.scrollHeight <= body.clientHeight) return;

    dialog.classList.add('gtt-editor-compact');
    if (body.scrollHeight <= body.clientHeight) return;

    dialog.classList.add('gtt-editor-wide');
    resizeFields();
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(fit);
  };

  // Rows and error messages can change without an input event. Ignore our own layout classes.
  const observer = new MutationObserver(schedule);
  observer.observe(dialog, { subtree: true, childList: true, attributeFilter: ['hidden'] });
  body.addEventListener('input', event => {
    if (event.target instanceof HTMLTextAreaElement) schedule();
  });
  window.addEventListener('resize', schedule);
  dialog.addEventListener('close', () => {
    observer.disconnect();
    window.removeEventListener('resize', schedule);
    cancelAnimationFrame(frame);
  }, { once: true });
  fit();
}
