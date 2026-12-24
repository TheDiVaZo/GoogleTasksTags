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
  isStarredGrouping,
} from '../settings/settingsSchema';
import { SettingsStore } from '../settings/SettingsStore';
import { DefaultListSetting } from './DefaultListSetting';
import { TabSettings } from './TabSettings';
import { TagSettings } from './TagSettings';

type BooleanSettingKey = {
  [K in keyof ExtensionSettings]: ExtensionSettings[K] extends boolean ? K : never;
}[keyof ExtensionSettings];

const BOOLEAN_KEYS: readonly BooleanSettingKey[] = [
  'showNativeTags',
  'showNativeTaskEditor',
  'replaceStarredBoard',
  'showStarredTags',
  'showNativeColumnCounts',
  'showNativeListsToolbar',
  'showSidebarTagsSection',
  'showListBadge',
  'showListBadgeIcon',
  'persistHiddenTags',
];

const BOOLEAN_KEY_SET = new Set<string>(BOOLEAN_KEYS);

const POPUP_DETECT_OPTIONS = { includePageLocale: false } as const;

class PopupController {
  private readonly tags = new TagSettings(() => this.updateResetButton());
  private readonly store = new SettingsStore();
  private readonly defaultList = new DefaultListSetting(id => { void this.updateSetting({ defaultListId: id }); });
  private readonly checkboxes = new Map<BooleanSettingKey, HTMLInputElement>();
  private readonly tabs = new TabSettings(
    () => this.store.get(),
    patch => { void this.updateSetting(patch); },
  );
  private readonly languageSelect = document.getElementById('languageSelect') as HTMLSelectElement | null;
  private readonly languageOptionAuto = document.getElementById(
    'languageOptionAuto',
  ) as HTMLOptionElement | null;
  private readonly listBadgeIconRow = document.getElementById('listBadgeIconRow');
  private readonly starredGrouping = document.getElementById('starredGroupingSelect') as HTMLSelectElement;
  private readonly starredGroupingRow = document.getElementById('starredGroupingRow')!;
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
    void this.defaultList.load();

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
  }

  private bindEvents(): void {
    this.languageSelect?.addEventListener('change', () => {
      const value = this.languageSelect?.value;
      if (isLanguageSetting(value)) {
        void this.updateSetting({ language: value });
      }
    });

    this.starredGrouping.addEventListener('change', () => {
      const value = this.starredGrouping.value;
      if (!this.starredGrouping.disabled && isStarredGrouping(value)) {
        void this.updateSetting({ starredGrouping: value });
      }
    });

    for (const [key, input] of this.checkboxes) {
      input.addEventListener('change', () => {
        void this.updateSetting({ [key]: input.checked });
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
    if (this.tags.orderBusy) return;
    const [next, resetOrder] = await Promise.all([this.store.reset(), this.tags.resetOrder()]);
    this.render(next);
    this.flashStatus(t(resetOrder ? 'popup.footer.reset_done' : 'tags.error.order'));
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

    this.tabs.render(settings);
    this.defaultList.render(settings.defaultListId);
    this.starredGrouping.value = settings.starredGrouping;
    this.starredGrouping.disabled = !settings.replaceStarredBoard;
    this.starredGroupingRow.classList.toggle('is-disabled', !settings.replaceStarredBoard);

    const listBadgeIconInput = this.checkboxes.get('showListBadgeIcon');
    const iconDisabled = !settings.showListBadge;
    if (listBadgeIconInput) {
      listBadgeIconInput.disabled = iconDisabled;
    }
    this.listBadgeIconRow?.classList.toggle('is-disabled', iconDisabled);

    this.updateResetButton(settings);
  }

  private updateResetButton(settings = this.store.get()): void {
    if (!this.resetBtn) return;
    this.resetBtn.disabled = this.tags.orderBusy ||
      (!this.tags.customOrder && areSettingsEqual(settings, DEFAULT_SETTINGS));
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
