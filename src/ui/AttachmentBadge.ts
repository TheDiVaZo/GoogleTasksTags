import { t } from '../i18n/i18n';
import { Icons } from './icons';

/** The badge is a shortcut into the same editor as the pencil. */
export function attachmentBadge(count: number, open: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'gtt-attachment-badge';
  button.dataset.gttAttachments = String(count);
  button.title = t('attachment.badge.open', { count });
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-haspopup', 'dialog');
  button.append(Icons.paperclip(15), String(count));
  for (const event of ['pointerdown', 'mousedown', 'dragstart']) {
    button.addEventListener(event, e => { e.preventDefault(); e.stopPropagation(); });
  }
  for (const event of ['keydown', 'keyup']) button.addEventListener(event, e => e.stopPropagation());
  button.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    open(button);
  });
  return button;
}
