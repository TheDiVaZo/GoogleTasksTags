import {
  getAutoDetectedLocaleLabel,
  i18n,
  isLanguageSetting,
  t,
} from '../i18n/i18n';
import {
  areSettingsEqual,
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type TagsSortOrder,
} from '../settings/settingsSchema';
import { SettingsStore } from '../settings/SettingsStore';
import { TagSettings } from './TagSettings';

type BooleanSettingKey = {
  [K in keyof ExtensionSettings]: ExtensionSettings[K] extends boolean ? K : never;
}[keyof ExtensionSettings];

const BOOLEAN_KEYS: readonly BooleanSettingKey[] = [
  'showNativeTags',
  'showNativeColumnCounts',
  'showNativeListsToolbar',
  'showSidebarTagsSection',
  'showSearchTab',
  'showListsTab',
  'showTagsTab',
  'showListBadge',
  'showListBadgeIcon',
  'persistHiddenTags',
];

const BOOLEAN_KEY_SET = new Set<string>(BOOLEAN_KEYS);
const VALID_SORT_ORDERS = new Set<TagsSortOrder>(['asc', 'desc', 'count_desc']);

const POPUP_DETECT_OPTIONS = { includePageLocale: false } as const;

class PopupController {
  private readonly tags = new TagSettings();
  private readonly store = new SettingsStore();
  private readonly checkboxes = new Map<BooleanSettingKey, HTMLInputElement>();
  private readonly sortButtons: HTMLButtonElement[] = [];
  private readonly languageSelect = document.getElementById('languageSelect') as HTMLSelectElement | null;
  private readonly languageOptionAuto = document.getElementById(
    'languageOptionAuto',
  ) as HTMLOptionElement | null;
  private readonly listBadgeIconRow = document.getElementById('listBadgeIconRow');
  private readonly tagsSortRow = document.getElementById('tagsSortRow');
  private readonly resetBtn = document.getElementById('resetBtn') as HTMLButtonElement | null;
  private readonly openTasksBtn = document.getElementById('openTasksBtn') as HTMLButtonElement | null;
  private readonly syncStatusEl = document.getElementById('syncStatus');
  private readonly versionBadgeEl = document.getElementById('versionBadge');

  private statusTimer: number | null = null;
  private unsubscribeStore: (() => void) | null = null;

  async init(): Promise<void> {
    this.renderVersion();
    this.collectElements();
    this.bindEvents();

    // Apply detected default locale immediately to avoid untranslated flicker before storage resolves
    i18n.setLanguageSetting(DEFAULT_SETTINGS.language, POPUP_DETECT_OPTIONS);
    this.applyLocale();

    this.store.startSyncListener();
    this.unsubscribeStore = this.store.subscribe((settings) => {
      this.render(settings);
    });

    const settings = await this.store.load();
    this.render(settings);
    this.tags.start();

    window.addEventListener('unload', () => {
      this.unsubscribeStore?.();
      this.tags.stop();
      this.store.stopSyncListener();
    });
  }

  private renderVersion(): void {
    if (!this.versionBadgeEl) {
      return;
    }
    try {
      const version = chrome?.runtime?.getManifest?.().version;
      if (version) {
        this.versionBadgeEl.textContent = `v${version}`;
      }
    } catch {
      // Ignore outside extension context
    }
  }

  private collectElements(): void {
    document.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-setting]').forEach((input) => {
      const key = input.dataset.setting;
      if (key && BOOLEAN_KEY_SET.has(key)) {
        this.checkboxes.set(key as BooleanSettingKey, input);
      }
    });

    document.querySelectorAll<HTMLButtonElement>('button[data-sort-order]').forEach((btn) => {
      this.sortButtons.push(btn);
    });
  }

  private bindEvents(): void {
    this.languageSelect?.addEventListener('change', () => {
      const value = this.languageSelect?.value;
      if (isLanguageSetting(value)) {
        void this.updateSetting({ language: value });
      }
    });

    for (const [key, input] of this.checkboxes) {
      input.addEventListener('change', () => {
        void this.updateSetting({ [key]: input.checked });
      });
    }

    for (const btn of this.sortButtons) {
      btn.addEventListener('click', () => {
        const order = btn.dataset.sortOrder as TagsSortOrder | undefined;
        if (!order || !VALID_SORT_ORDERS.has(order)) {
          return;
        }
        void this.updateSetting({ tagsSortOrder: order });
      });
    }

    this.resetBtn?.addEventListener('click', () => {
      void this.handleReset();
    });

    this.openTasksBtn?.addEventListener('click', () => {
      this.openGoogleTasks();
    });
  }

  private async updateSetting(patch: Partial<ExtensionSettings>): Promise<void> {
    const next = await this.store.update(patch);
    this.render(next);
    this.flashStatus(t('popup.footer.saved'));
  }

  private async handleReset(): Promise<void> {
    const next = await this.store.reset();
    this.render(next);
    this.flashStatus(t('popup.footer.reset_done'));
  }

  private storageStatus(): string {
    return t(`popup.footer.${this.store.storageArea}_status`);
  }

  private applyLocale(): void {
    document.documentElement.lang = i18n.getLocale();
    document.title = t('popup.title');
    i18n.applyToDocument(document);
    this.tags.refreshLocale();

    if (this.languageOptionAuto) {
      this.languageOptionAuto.textContent = t('popup.language.auto', {
        detected: getAutoDetectedLocaleLabel(POPUP_DETECT_OPTIONS),
      });
    }

    if (this.syncStatusEl && this.statusTimer === null) {
      this.syncStatusEl.textContent = this.storageStatus();
    }
  }

  private render(settings: ExtensionSettings): void {
    i18n.setLanguageSetting(settings.language, POPUP_DETECT_OPTIONS);
    this.applyLocale();

    if (this.languageSelect) {
      this.languageSelect.value = settings.language;
    }

    for (const [key, input] of this.checkboxes) {
      input.checked = settings[key];
    }

    for (const btn of this.sortButtons) {
      const isSelected = btn.dataset.sortOrder === settings.tagsSortOrder;
      btn.setAttribute('aria-checked', String(isSelected));
    }

    const listBadgeIconInput = this.checkboxes.get('showListBadgeIcon');
    const iconDisabled = !settings.showListBadge;
    if (listBadgeIconInput) {
      listBadgeIconInput.disabled = iconDisabled;
    }
    this.listBadgeIconRow?.classList.toggle('is-disabled', iconDisabled);

    const sortDisabled = !settings.showTagsTab;
    this.tagsSortRow?.classList.toggle('is-disabled', sortDisabled);
    for (const btn of this.sortButtons) {
      btn.disabled = sortDisabled;
    }

    if (this.resetBtn) {
      this.resetBtn.disabled = areSettingsEqual(settings, DEFAULT_SETTINGS);
    }
  }

  private flashStatus(message: string): void {
    if (!this.syncStatusEl) {
      return;
    }
    if (this.statusTimer !== null) {
      window.clearTimeout(this.statusTimer);
    }
    this.syncStatusEl.textContent = this.store.storageArea === 'memory' ? this.storageStatus() : message;
    this.syncStatusEl.classList.add('is-highlight');

    this.statusTimer = window.setTimeout(() => {
      if (this.syncStatusEl) {
        this.syncStatusEl.textContent = this.storageStatus();
        this.syncStatusEl.classList.remove('is-highlight');
      }
      this.statusTimer = null;
    }, 1600);
  }

  private openGoogleTasks(): void {
    const url = 'https://tasks.google.com/';
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      void chrome.tabs.create({ url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }
}

const controller = new PopupController();
void controller.init();
