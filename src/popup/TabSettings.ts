import { t } from '../i18n/i18n';
import type { ExtensionSettings, TabActions } from '../settings/settingsSchema';
import { isTabId, reorderTabs, TAB_IDS, type TabId } from '../settings/tabs';
import { bindTabReorder, dragGripIcon, tabIcon } from '../ui/tabReorder';

type TabSettingsPatch = Partial<Pick<ExtensionSettings, 'tabs' | 'startupTab' | 'tabActions'>>;

function createRow(id: TabId) {
  const template = document.getElementById('tabRowTemplate') as HTMLTemplateElement;
  const row = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
  row.dataset.gttTabId = id;
  const grip = row.querySelector<HTMLButtonElement>('[data-gtt-tab-grip]')!;
  grip.append(dragGripIcon());

  const visibility = row.querySelector('input')!;
  visibility.id = `tabVisible-${id}`;
  visibility.dataset.tabVisible = id;
  const heading = row.querySelector('h3')!;
  const name = document.createElement('span');
  name.dataset.i18n = `nav.tab.${id}`;
  const options = document.getElementById(`tabOptions-${id}`) as HTMLTemplateElement | null;
  const title = document.createElement('button');
  title.append(tabIcon(id, false, 17), name);
  heading.append(title);

  const panel = document.createElement('div');
  panel.className = 'tab-options';
  panel.id = `tabPanel-${id}`;
  panel.hidden = true;
  if (options) panel.append(options.content.cloneNode(true));
  const actions = new Map<keyof TabActions, HTMLInputElement>();
  const actionTemplate = document.getElementById('tabActionsTemplate') as HTMLTemplateElement;
  panel.append(actionTemplate.content.cloneNode(true));
  for (const input of panel.querySelectorAll<HTMLInputElement>('input[data-tab-action]')) {
    const key = input.dataset.tabAction as keyof TabActions;
    if (id === 'search' && key === 'showColumnActions') input.closest('label')!.remove();
    else actions.set(key, input);
  }
  row.append(panel);
  title.type = 'button';
  title.setAttribute('aria-controls', panel.id);
  title.setAttribute('aria-expanded', 'false');
  title.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    title.setAttribute('aria-expanded', String(!panel.hidden));
  });
  return { row, grip, title, visibility, actions };
}

/** Preserve open settings and keyboard focus as tabs move in either UI. */
export class TabSettings {
  private readonly container = document.getElementById('tabRows')!;
  private readonly rows = new Map(TAB_IDS.map(id => [id, createRow(id)]));
  private readonly startup = document.getElementById('startupTabSelect') as HTMLSelectElement;
  private readonly restore = document.getElementById('restoreTabOrder') as HTMLButtonElement;
  private readonly hint = document.getElementById('lastTabHint')!;

  constructor(read: () => ExtensionSettings, save: (patch: TabSettingsPatch) => void) {
    for (const [id, { row, visibility, actions }] of this.rows) {
      this.container.append(row);
      for (const [key, input] of actions) {
        input.addEventListener('change', () => {
          if (input.disabled) return;
          const { tabActions } = read();
          save({ tabActions: { ...tabActions, [id]: { ...tabActions[id], [key]: input.checked } } });
        });
      }
      visibility.addEventListener('change', () => {
        const tabs = read().tabs.map(tab =>
          tab.id === id ? { id, visible: visibility.checked } : tab);
        if (!tabs.some(tab => tab.visible)) {
          visibility.checked = true;
          return;
        }
        save({ tabs });
      });
    }
    bindTabReorder(this.container, (from, to) => {
      save({ tabs: reorderTabs(read().tabs, from, to) });
    });
    this.startup.addEventListener('change', () => {
      const startupTab = this.startup.value;
      if (startupTab === 'google' || startupTab === 'last' || isTabId(startupTab)) {
        save({ startupTab });
      }
    });
    this.restore.addEventListener('click', () => {
      const tabs = read().tabs;
      save({ tabs: TAB_IDS.map(id => tabs.find(tab => tab.id === id)!) });
    });
  }

  render({ tabs, startupTab, tabActions, replaceStarredBoard, starredGrouping }: ExtensionSettings): void {
    const active = document.activeElement;
    const visibleCount = tabs.filter(tab => tab.visible).length;
    this.hint.hidden = visibleCount > 1;
    this.restore.disabled = tabs.every(({ id }, index) => id === TAB_IDS[index]);
    const options = [new Option(t('popup.tabs.google'), 'google'), new Option(t('popup.tabs.last'), 'last')];

    tabs.forEach(({ id, visible }, index) => {
      const { row, grip, title, visibility, actions } = this.rows.get(id)!;
      const name = t(`nav.tab.${id}`);
      if (visible) options.push(new Option(name, id));
      title.title = t('popup.tabs.options', { name });
      title.setAttribute('aria-label', title.title);
      for (const [key, input] of actions) {
        input.checked = tabActions[id][key];
        input.disabled = id === 'starred' && (
          !replaceStarredBoard || (key === 'showColumnActions' && starredGrouping === 'single')
        );
        input.closest('label')!.classList.toggle('is-disabled', input.disabled);
      }
      grip.title = t('nav.reorder', { name });
      grip.setAttribute('aria-label', grip.title);
      visibility.checked = visible;
      visibility.disabled = visible && visibleCount === 1;
      const description = t('popup.tabs.visible', { name });
      visibility.setAttribute('aria-label', description);
      visibility.parentElement!.title = visibility.disabled ? t('popup.tabs.last_visible') : description;
      const previous = this.container.children[index];
      if (previous !== row) this.container.insertBefore(row, previous ?? null);
    });

    this.startup.replaceChildren(...options);
    this.startup.value = startupTab;
    if (active instanceof HTMLElement && this.container.contains(active) && document.activeElement !== active) {
      active.focus({ preventScroll: true });
    }
  }
}
