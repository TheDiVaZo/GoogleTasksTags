import { RepositoryError, TaskRepository } from '../data/TaskRepository';
import { TaskService } from '../data/TaskService';
import { type NativeTaskLookup, TaskStore } from '../data/TaskStore';
import { DomBridge } from '../integration/DomBridge';
import { NativeTagRenderer } from '../integration/NativeTagRenderer';
import { Navigation } from '../integration/Navigation';
import { PageObserver } from '../integration/PageObserver';
import { ThemeAdapter } from '../integration/ThemeAdapter';
import type { ExtensionTab, TagFilterItem } from '../shared/types';
import { createAuthBanner } from '../ui/AuthBanner';
import { closeAllFloatingPopups, syncAllFloatingPopupThemes } from '../ui/popupManager';
import { SearchView } from '../ui/SearchView';
import { TagsView } from '../ui/TagsView';

type AppState =
  | { status: 'ready' }
  | { status: 'loading' }
  | { status: 'auth_required'; message: string }
  | { status: 'config_error'; message: string }
  | { status: 'api_error'; message: string };

class GoogleTasksTagsApp {
  private readonly store = new TaskStore();
  private readonly domBridge = new DomBridge();
  private readonly themeAdapter = new ThemeAdapter();
  private readonly nativeTagRenderer: NativeTagRenderer;
  private readonly repository = new TaskRepository(this.store, this.domBridge);
  private readonly taskService: TaskService;
  private readonly navigation: Navigation;
  private readonly pageObserver: PageObserver;

  private readonly searchView: SearchView;
  private readonly tagsView: TagsView;

  private rootEl: HTMLElement | null = null;
  private viewSlotEl: HTMLElement | null = null;
  private loadingBarEl: HTMLElement | null = null;
  private workspaceParentEl: HTMLElement | null = null;

  private detachRootTheme: (() => void) | null = null;
  private unsubscribePopupTheme: (() => void) | null = null;
  private stopNativeObserver: (() => void) | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private toastEl: HTMLElement | null = null;
  private toastTimer: number | null = null;

  private appState: AppState = { status: 'ready' };
  private domTagCounts = new Map<string, number>();
  private isRouteMounted = false;
  private hasLoadedOnce = false;
  private nativeChangedWhileAway = false;

  constructor() {
    this.nativeTagRenderer = new NativeTagRenderer(this.themeAdapter, {
      onDomTagsChange: (counts) => {
        this.domTagCounts = counts;
        this.syncSidebarTags();
      },
      getFallbackTagsByTaskId: (taskId) => this.store.getTaskTagsById(taskId),
      getAvailableTags: () => this.getKnownTags(),
      onAddTag: (lookup, tag) => this.handleNativeTagMutation(lookup, 'add', tag),
      onRemoveTag: (lookup, tag) => this.handleNativeTagMutation(lookup, 'remove', tag),
    });

    this.navigation = new Navigation(
      (tab) => {
        this.handleTabChange(tab);
      },
      this.themeAdapter,
      (entries) => {
        this.store.setSidebarListVisibility(entries);
      },
      () => {
        this.ensureCustomWorkspaceActive();
      },
      (tag) => {
        this.handleTagToggle(tag);
      },
    );

    this.taskService = new TaskService(
      this.repository,
      this.store,
      this.domBridge,
      () => {
        // Return to native view before delegating to Google Tasks' native date/time dialog
        this.navigation.setActiveTab(null, true);
      },
      () => this.navigation.activateNativeAllTasksTab(),
    );

    const handleNotify = (message: string, tone: 'info' | 'error' = 'info') => {
      this.showToast(message, tone);
    };
    const handleRefresh = () => {
      void this.loadTasks(true);
    };

    this.searchView = new SearchView({
      store: this.store,
      taskService: this.taskService,
      onRefresh: handleRefresh,
      onNotify: handleNotify,
    });

    this.tagsView = new TagsView({
      store: this.store,
      taskService: this.taskService,
      onRefresh: handleRefresh,
      onNotify: handleNotify,
    });

    this.pageObserver = new PageObserver((active) => {
      if (active) {
        this.mountOnTasksPage();
      } else {
        this.unmountFromPage();
      }
    });
  }

  start(): void {
    this.pageObserver.start();
  }

  private mountOnTasksPage(): void {
    if (this.isRouteMounted) {
      return;
    }
    this.isRouteMounted = true;

    this.navigation.start();
    this.nativeTagRenderer.setHiddenTags(this.store.getHiddenTags());
    this.nativeTagRenderer.start();
    this.syncSidebarTags();

    this.unsubscribePopupTheme = this.themeAdapter.subscribe((isDark) => {
      syncAllFloatingPopupThemes(isDark);
    });

    this.unsubscribeStore = this.store.subscribe(() => {
      this.renderActiveView();
      this.syncSidebarTags();
      this.nativeTagRenderer.scheduleSync();
    });

    this.stopNativeObserver = this.domBridge.observeNativeChanges(
      () => {
        this.nativeChangedWhileAway = true;
      },
      () => this.navigation.getActiveTab() !== null,
    );

    window.addEventListener('focus', this.handleWindowFocus);

    if (!this.hasLoadedOnce) {
      void this.trySilentInitialLoad();
    }
  }

  private unmountFromPage(): void {
    if (!this.isRouteMounted) {
      return;
    }
    this.isRouteMounted = false;

    closeAllFloatingPopups();
    window.removeEventListener('focus', this.handleWindowFocus);
    this.stopNativeObserver?.();
    this.stopNativeObserver = null;

    this.unsubscribePopupTheme?.();
    this.unsubscribePopupTheme = null;

    this.unsubscribeStore?.();
    this.unsubscribeStore = null;

    this.nativeTagRenderer.stop();
    this.navigation.setActiveTab(null, false);
    this.navigation.stop();
    this.teardownOverlay();
  }

  private async trySilentInitialLoad(): Promise<void> {
    try {
      await this.repository.refreshAll();
      this.hasLoadedOnce = true;
      this.appState = { status: 'ready' };
      this.syncSidebarTags();
      this.nativeTagRenderer.scheduleSync();
    } catch {
      // Non-interactive background preload: silently fall back to DOM-discovered tags
      // until the user opens a custom tab and explicitly signs in.
    }
  }

  private handleTagToggle(tag: string): void {
    this.store.toggleTagVisibility(tag);
    this.nativeTagRenderer.setHiddenTags(this.store.getHiddenTags());
    this.syncSidebarTags();
  }

  private syncSidebarTags(): void {
    const counts = new Map<string, number>();

    if (this.hasLoadedOnce) {
      for (const [tag, count] of this.store.getAllTagCounts()) {
        counts.set(tag, count);
      }
      for (const [tag, count] of this.domTagCounts) {
        if (!counts.has(tag)) {
          counts.set(tag, count);
        }
      }
    } else {
      for (const [tag, count] of this.domTagCounts) {
        counts.set(tag, count);
      }
    }

    const hiddenTags = this.store.getHiddenTags();
    for (const hiddenTag of hiddenTags) {
      if (!counts.has(hiddenTag)) {
        counts.set(hiddenTag, 0);
      }
    }

    const items: TagFilterItem[] = Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
      .map(([tag, activeCount]) => ({
        tag,
        activeCount,
        visible: !hiddenTags.has(tag),
      }));

    this.navigation.setTagFilterItems(items);
  }

  private getKnownTags(): string[] {
    const tags = new Set<string>();
    for (const tag of this.store.getAllTagCounts().keys()) {
      tags.add(tag);
    }
    for (const tag of this.domTagCounts.keys()) {
      tags.add(tag);
    }
    for (const tag of this.store.getHiddenTags()) {
      tags.add(tag);
    }
    return Array.from(tags).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }

  private async handleNativeTagMutation(
    lookup: NativeTaskLookup,
    mode: 'add' | 'remove',
    tag: string,
  ): Promise<boolean> {
    let task = this.store.findNativeTask(lookup);

    if (!task || this.nativeChangedWhileAway) {
      try {
        await this.repository.refreshAll();
        this.hasLoadedOnce = true;
        this.nativeChangedWhileAway = false;
        this.appState = { status: 'ready' };
      } catch (error) {
        if (error instanceof RepositoryError && error.code === 'AUTH_REQUIRED') {
          try {
            await this.repository.signIn();
            await this.repository.refreshAll();
            this.hasLoadedOnce = true;
            this.nativeChangedWhileAway = false;
            this.appState = { status: 'ready' };
          } catch (signInError) {
            const msg =
              signInError instanceof Error
                ? signInError.message
                : 'Не удалось войти в Google Tasks для изменения тегов.';
            this.showToast(msg, 'error');
            return false;
          }
        } else {
          const msg =
            error instanceof Error ? error.message : 'Не удалось синхронизировать задачи.';
          this.showToast(msg, 'error');
          return false;
        }
      }
      task = this.store.findNativeTask(lookup);
    }

    if (!task) {
      this.showToast('Не удалось найти задачу для обновления тегов.', 'error');
      return false;
    }

    const res =
      mode === 'add'
        ? await this.taskService.addTag(task, tag)
        : await this.taskService.removeTag(task, tag);

    if (res.message) {
      this.showToast(res.message, res.ok ? 'info' : 'error');
    }

    return res.ok;
  }

  private readonly handleWindowFocus = (): void => {
    if (this.navigation.getActiveTab() !== null && this.hasLoadedOnce) {
      void this.loadTasks(false);
    }
  };

  private handleTabChange(tab: ExtensionTab): void {
    closeAllFloatingPopups();
    if (tab === null) {
      this.hideCustomWorkspace();
      this.nativeTagRenderer.scheduleSync();
      return;
    }

    this.store.setSidebarListVisibility(this.navigation.getSidebarListVisibility());
    this.showCustomWorkspace();

    if (!this.hasLoadedOnce || this.nativeChangedWhileAway) {
      this.nativeChangedWhileAway = false;
      void this.loadTasks(false);
    } else {
      this.repository.syncStarredFromDom();
      this.renderActiveView();
    }

    if (tab === 'search') {
      requestAnimationFrame(() => {
        this.searchView.focusInput();
      });
    }
  }

  private ensureCustomWorkspaceActive(): void {
    if (this.navigation.getActiveTab() === null) {
      return;
    }
    const mainWorkspace = this.navigation.findMainWorkspace();
    if (!mainWorkspace) {
      return;
    }
    if (
      !this.rootEl?.isConnected ||
      this.rootEl.parentElement !== mainWorkspace ||
      !mainWorkspace.classList.contains('gtt-workspace-custom-active') ||
      this.rootEl.hidden
    ) {
      this.showCustomWorkspace();
    }
  }

  private ensureOverlayContainer(): HTMLElement | null {
    const mainWorkspace = this.navigation.findMainWorkspace();
    if (this.rootEl?.isConnected && (!mainWorkspace || this.rootEl.parentElement === mainWorkspace)) {
      return this.rootEl;
    }

    if (this.rootEl?.isConnected && mainWorkspace && this.rootEl.parentElement !== mainWorkspace) {
      this.workspaceParentEl?.classList.remove('gtt-workspace-custom-active');
      mainWorkspace.appendChild(this.rootEl);
      this.workspaceParentEl = mainWorkspace;
      return this.rootEl;
    }

    if (this.rootEl) {
      this.teardownOverlay();
    }

    if (!mainWorkspace) {
      return null;
    }

    const root = document.createElement('div');
    root.className = 'gtt-root';
    root.hidden = true;

    const loadingBar = document.createElement('div');
    loadingBar.className = 'gtt-loading-bar';
    loadingBar.hidden = true;
    root.appendChild(loadingBar);

    const viewSlot = document.createElement('div');
    viewSlot.className = 'gtt-view-slot';
    root.appendChild(viewSlot);

    mainWorkspace.appendChild(root);

    this.rootEl = root;
    this.workspaceParentEl = mainWorkspace;
    this.loadingBarEl = loadingBar;
    this.viewSlotEl = viewSlot;
    this.detachRootTheme = this.themeAdapter.attach(root);

    return root;
  }

  private showCustomWorkspace(): void {
    const root = this.ensureOverlayContainer();
    if (!root || !root.parentElement) {
      return;
    }

    this.workspaceParentEl = root.parentElement;
    this.workspaceParentEl.classList.add('gtt-workspace-custom-active');
    root.hidden = false;
    this.themeAdapter.syncAll();
    this.renderActiveView();
  }

  private hideCustomWorkspace(): void {
    this.workspaceParentEl?.classList.remove('gtt-workspace-custom-active');
    document.querySelectorAll('.gtt-workspace-custom-active').forEach((el) => {
      el.classList.remove('gtt-workspace-custom-active');
    });

    if (this.rootEl) {
      this.rootEl.hidden = true;
    }
  }

  private teardownOverlay(): void {
    this.hideCustomWorkspace();
    this.detachRootTheme?.();
    this.detachRootTheme = null;
    this.rootEl?.remove();
    this.rootEl = null;
    this.workspaceParentEl = null;
    this.viewSlotEl = null;
    this.loadingBarEl = null;
  }

  private async loadTasks(showLoadingToast: boolean): Promise<void> {
    if (this.loadingBarEl) {
      this.loadingBarEl.hidden = false;
    }
    if (!this.hasLoadedOnce) {
      this.appState = { status: 'loading' };
      this.renderActiveView();
    }

    try {
      await this.repository.refreshAll();
      this.hasLoadedOnce = true;
      this.appState = { status: 'ready' };
      if (showLoadingToast) {
        this.showToast('Задачи синхронизированы с Google Tasks', 'info');
      }
    } catch (error) {
      if (error instanceof RepositoryError) {
        if (error.code === 'AUTH_REQUIRED') {
          this.appState = { status: 'auth_required', message: error.message };
        } else if (error.code === 'CONFIG_ERROR') {
          this.appState = { status: 'config_error', message: error.message };
        } else {
          this.appState = { status: 'api_error', message: error.message };
        }
      } else {
        this.appState = {
          status: 'api_error',
          message: error instanceof Error ? error.message : 'Ошибка загрузки задач.',
        };
      }
    } finally {
      if (this.loadingBarEl) {
        this.loadingBarEl.hidden = true;
      }
      this.renderActiveView();
    }
  }

  private async handleSignIn(): Promise<void> {
    try {
      await this.repository.signIn();
      await this.loadTasks(false);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Не удалось выполнить вход.';
      this.showToast(msg, 'error');
    }
  }

  private renderActiveView(): void {
    const tab = this.navigation.getActiveTab();
    if (tab === null || !this.viewSlotEl) {
      return;
    }

    if (
      this.appState.status === 'auth_required' ||
      this.appState.status === 'config_error' ||
      this.appState.status === 'api_error'
    ) {
      const banner = createAuthBanner({
        mode: this.appState.status,
        message: this.appState.message,
        onSignIn: () => {
          void this.handleSignIn();
        },
        onRetry: () => {
          void this.loadTasks(false);
        },
      });
      this.viewSlotEl.replaceChildren(banner);
      return;
    }

    if (tab === 'search') {
      this.searchView.update();
      if (this.viewSlotEl.firstElementChild !== this.searchView.getElement()) {
        this.viewSlotEl.replaceChildren(this.searchView.getElement());
      }
    } else if (tab === 'tags') {
      this.tagsView.update();
      if (this.viewSlotEl.firstElementChild !== this.tagsView.getElement()) {
        this.viewSlotEl.replaceChildren(this.tagsView.getElement());
      }
    }
  }

  private showToast(message: string, tone: 'info' | 'error' = 'info'): void {
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastEl?.remove();

    const toast = document.createElement('div');
    toast.className = tone === 'error' ? 'gtt-toast gtt-toast-error' : 'gtt-toast';
    toast.setAttribute('role', 'status');
    toast.textContent = message;
    document.body.appendChild(toast);
    this.toastEl = toast;

    this.toastTimer = window.setTimeout(() => {
      toast.remove();
      if (this.toastEl === toast) {
        this.toastEl = null;
      }
    }, 4500);
  }
}

// Prevent duplicate bootstrapping if content script is evaluated more than once
const GLOBAL_FLAG = '__gttExtensionInitialized';
const globalWindow = window as unknown as Record<string, unknown>;
if (!globalWindow[GLOBAL_FLAG]) {
  globalWindow[GLOBAL_FLAG] = true;
  const app = new GoogleTasksTagsApp();
  app.start();
}
