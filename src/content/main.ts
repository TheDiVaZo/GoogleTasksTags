import { RepositoryError, TaskRepository } from '../data/TaskRepository';
import { TaskMutationService } from '../data/TaskMutationService';
import { TaskDeletionService } from '../data/TaskDeletionService';
import { TaskService } from '../data/TaskService';
import { type NativeTaskLookup, TaskStore } from '../data/TaskStore';
import { usesTaskDates } from '../domain/BoardView';
import { BOARDS, type BoardId } from '../domain/BoardDefinitions';
import { createTaskDraft, type TaskCreationContext } from '../domain/TaskCreation';
import { i18n, t } from '../i18n/i18n';
import { DomBridge } from '../integration/DomBridge';
import { NativeTagRenderer } from '../integration/NativeTagRenderer';
import { NativeListActions } from '../integration/NativeListActions';
import { nativeDeleteTarget, NativeTaskActions } from '../integration/NativeTaskActions';
import { Navigation } from '../integration/Navigation';
import { acceptsEvent, accountSender, type AccountBinding } from '../shared/account';
import { startDeleteTrace } from '../shared/deleteDiagnostics';
import { logger } from '../shared/Logger';
import type { LoadReason } from '../shared/LogTypes';
import { AccountController } from './AccountController';
import { ThemeAdapter } from '../integration/ThemeAdapter';
import { BoardStore } from '../settings/BoardStore';
import type { ExtensionSettings } from '../settings/settingsSchema';
import { SettingsStore } from '../settings/SettingsStore';
import { TagOrderStore } from '../settings/TagOrderStore';
import type { ExtensionTab, TagFilterItem, TaskEditTarget } from '../shared/types';
import type { BackgroundRequest, BoardChangeEvent, TaskLoadProgress } from '../shared/messages';
import { watchTagColors } from '../ui/tagColors';
import { createAuthBanner } from '../ui/AuthBanner';
import type { BoardToolbarOptions } from '../ui/BoardToolbar';
import { closeAllFloatingPopups, syncAllFloatingPopupThemes } from '../ui/popupManager';
import { TaskBoardView } from '../ui/TaskBoardView';
import { ColumnManager, type ColumnTarget } from '../ui/ColumnManager';
import { TaskEditor } from '../ui/editor/TaskEditor';
import type { TaskEditHandler } from '../ui/TaskCard';

type AppState =
  | { status: 'ready' }
  | { status: 'loading' }
  | { status: 'auth_required'; message: string }
  | { status: 'config_error'; message: string }
  | { status: 'api_error'; message: string };

class GoogleTasksTagsApp {
  private readonly store = new TaskStore();
  private readonly settingsStore = new SettingsStore();
  private readonly tagOrder = new TagOrderStore(() => {
    this.lastTagSettingsChange = Date.now();
    this.syncSidebarTags();
    const tab = this.navigation.getActiveTab();
    if (tab === 'tags' || (tab === 'starred' && this.settingsStore.get().starredGrouping === 'tags')) {
      this.renderActiveView();
    }
  });
  private readonly boards = new BoardStore((id) => {
    if (id === 'native') {
      this.nativeTagRenderer.scheduleSync();
      if (this.nativeChangedWhileAway) this.refreshNativeDates();
    } else if (this.navigation.getActiveTab() === id) {
      this.renderActiveView();
    }
  });
  private readonly domBridge = new DomBridge();
  private readonly themeAdapter = new ThemeAdapter();
  private readonly nativeTagRenderer: NativeTagRenderer;
  private readonly repository = new TaskRepository(
    this.store, this.domBridge, (list, title) => this.nativeLists.confirmed(list, title),
  );
  private readonly mutations = new TaskMutationService(
    this.repository, this.store, previous => {
      if (this.isRouteMounted) this.nativeTagRenderer.reconcileBulkChange([previous]);
    },
  );
  private readonly deletions = new TaskDeletionService(this.store, this.repository, this.mutations);
  private readonly columns = new ColumnManager(
    this.repository, this.mutations, this.themeAdapter, (message, tone) => this.showToast(message, tone),
  );
  private readonly nativeLists = new NativeListActions({
    onRename: (id, title, next) => this.changeNativeList(id, title, next),
    onDelete: (id, title) => this.changeNativeList(id, title, null),
  });
  private readonly editor = new TaskEditor(
    this.store, this.repository, this.domBridge, this.themeAdapter, () => this.getKnownTags(),
    this.mutations,
    (task, starred) => {
      if (starred && this.isRouteMounted) this.domBridge.queueCreatedStar(task);
    },
  );
  private readonly taskService: TaskService;
  private readonly navigation: Navigation;
  private readonly send = accountSender();

  private readonly views: Record<NonNullable<ExtensionTab>, TaskBoardView>;

  private rootEl: HTMLElement | null = null;
  private viewSlotEl: HTMLElement | null = null;
  private loadingBarEl: HTMLElement | null = null;
  private workspaceParentEl: HTMLElement | null = null;

  private detachRootTheme: (() => void) | null = null;
  private unsubscribePopupTheme: (() => void) | null = null;
  private stopNativeObserver: (() => void) | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private unsubscribeSettings: (() => void) | null = null;
  private unsubscribeHiddenTags: (() => void) | null = null;
  private stopTagColors: (() => void) | null = null;
  private toastEl: HTMLElement | null = null;
  private toastTimer: number | null = null;
  private midnightTimer: number | null = null;

  private appState: AppState = { status: 'ready' };
  private domTagCounts = new Map<string, number>();
  private lastPersistHiddenTags = this.settingsStore.get().persistHiddenTags;
  private settingsLoaded = false;
  private isRouteMounted = false;
  private hasLoadedOnce = false;
  private wasHidden = false;
  private lastTagSettingsChange = 0;
  private nativeChangedWhileAway = false;
  private readonly nativeActions = new NativeTaskActions((id, traceId) => this.refreshForNativeAction(id, traceId));

  constructor(switched: boolean) {
    this.repository.setPendingTransform(tasks => this.mutations.overlay(tasks));
    this.nativeTagRenderer = new NativeTagRenderer(this.themeAdapter, {
      board: this.boardOptions('native'),
      getSnapshot: () => this.store.getDisplaySnapshot(),
      syncNativeStar: (el) => this.domBridge.syncNativeStar(el),
      onDomStarsChange: changes => {
        if (this.navigation.getActiveTab()) this.store.applyStarredStates(task => changes.get(task.id));
      },
      // Google may retain the previous user's rows during a same-document switch.
      includeInCatalog: switched ? id => this.store.getTaskTagsById(id) !== null : undefined,
      onDomTagsChange: (counts) => {
        this.domTagCounts = counts;
        this.syncSidebarTags();
      },
      getFallbackTagsByTaskId: (taskId) => this.store.getTaskTagsById(taskId),
      getAvailableTags: () => this.getKnownTags(),
      getStoredParentId: lookup => this.store.findNativeTaskById(lookup)?.parent,
      onEdit: (lookup, trigger, target) => this.handleNativeTask(lookup, trigger, target ?? 'task'),
      onDelete: (lookup, trigger) => this.handleNativeTask(lookup, trigger, 'delete'),
      isDeleted: (id, listId) => this.deletions.isDeleted(id, listId),
      onAddTag: (lookup, tag) => this.handleNativeTagMutation(lookup, 'add', tag),
      onRemoveTag: (lookup, tag) => this.handleNativeTagMutation(lookup, 'remove', tag),
    });

    const onTagMove = (from: string, to: string) => {
      // Work against the full catalog, including tags hidden by board filters.
      void this.tagOrder.move(from, to, this.getKnownTags()).catch(() => {
        if (this.isRouteMounted) this.showToast(t('tags.error.order'), 'error');
      });
    };
    this.navigation = new Navigation(this.themeAdapter, {
      onTabChange: tab => this.handleTabChange(tab),
      onListVisibilityChange: entries => {
        this.nativeTagRenderer.setHiddenLists(entries?.filter(e => !e.visible).map(e => e.domListId) ?? []);
        this.store.setSidebarListVisibility(entries);
      },
      onWorkspaceCheck: () => this.ensureCustomWorkspaceActive(),
      onTagToggle: tag => this.handleTagToggle(tag),
      onTagAction: action => this.columns.tagAction(action, tag => this.navigation.hasTag(tag)),
      onTagMove,
      onError: message => this.showToast(message, 'error'),
      onReorder: tabs => { void this.settingsStore.update({ tabs }); },
      onRemember: id => { void this.settingsStore.saveLastTab(id); },
    });

    this.taskService = new TaskService(
      this.repository,
      this.store,
      this.domBridge,
      () => {
        // Return to native view before delegating to Google Tasks' native date/time dialog
        this.navigation.showNativeWorkspace();
      },
      () => this.navigation.activateNativeAllTasksTab(),
      this.mutations,
      this.deletions,
    );

    const handleNotify = (message: string, tone: 'info' | 'error' = 'info') => {
      this.showToast(message, tone);
    };
    const handleRefresh = () => {
      void this.loadTasks(true, 'manual');
    };

    const onEdit: TaskEditHandler = async (task, trigger, target) => {
      const opening = logger.startOperation('editor.open', { source: 'board' });
      // Drafts need confirmed positions. A failed drop already reports its error
      // on the board, so open the restored order in that case.
      const tab = this.navigation.getActiveTab();
      await this.mutations.waitForSubtaskMoves(task).catch(() => undefined);
      if (!this.isRouteMounted || tab !== this.navigation.getActiveTab()) return opening.cancel();
      const selected = target === 'parent' ? this.store.getParentTask(task) : this.store.getTaskById(task.listId, task.id);
      if (selected && !this.store.isPendingDelete(selected)) {
        opening.step('cache_hit');
        this.editor.open(selected, trigger);
        opening.finish({ subtask: !!selected.parent });
      } else {
        opening.fail();
        this.showToast(t(target === 'parent' ? 'editor.parentUnavailable' : 'editor.unavailable'), 'error');
      }
    };
    const shared = {
      onEdit, onTagMove,
      onColumnChange: (target: ColumnTarget, title: string | null) => this.columns.change(target, title),
      onCreate: (context: TaskCreationContext, trigger: HTMLButtonElement) => this.openCreator(context, trigger),
      store: this.store,
      taskService: this.taskService,
      onRefresh: handleRefresh,
      onNotify: handleNotify,
    };
    const view = (id: NonNullable<ExtensionTab>) => new TaskBoardView({ ...shared, board: this.boardOptions(id) });
    this.views = {
      search: view('search'),
      lists: view('lists'),
      tags: view('tags'),
      starred: view('starred'),
    };
  }

  start(): void {
    this.mountOnTasksPage();
  }

  stop(): void {
    this.unmountFromPage();
  }

  private boardOptions(id: BoardId): BoardToolbarOptions {
    return {
      id,
      getSettings: () => this.boards.getSettings(id),
      getQuery: () => this.boards.getQuery(id),
      onQueryChange: (value) => this.boards.setQuery(id, value),
      onApply: (settings) => {
        void this.boards.apply(id, settings);
        if (id === 'native' && !this.hasLoadedOnce && usesTaskDates(settings)) {
          void this.trySilentInitialLoad();
        }
      },
      getTags: () => this.getKnownTags(),
      getLists: () => {
        const lists = this.store.getSnapshot().lists;
        return lists.length || id !== 'native' ? lists : this.nativeTagRenderer.getNativeLists();
      },
    };
  }

  private scheduleDateRefresh(): void {
    // Local calendar days can be shorter or longer than 24 hours.
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    this.midnightTimer = window.setTimeout(() => {
      this.renderActiveView();
      this.nativeTagRenderer.scheduleSync();
      this.scheduleDateRefresh();
    }, midnight.getTime() - Date.now());
  }

  private mountOnTasksPage(): void {
    if (this.isRouteMounted) {
      return;
    }
    this.isRouteMounted = true;
    this.deletions.start();
    this.stopTagColors = watchTagColors(manualTags => {
      this.lastTagSettingsChange = Date.now();
      this.store.setManualTags(manualTags);
    });
    chrome.runtime.onMessage.addListener(this.handleTaskChange);

    this.settingsLoaded = false;
    this.applySettings(this.settingsStore.get(), false);
    this.settingsStore.startSyncListener();
    this.unsubscribeSettings = this.settingsStore.subscribe((settings, restored) => {
      this.applySettings(settings, this.settingsLoaded && !restored);
    });
    this.unsubscribeHiddenTags = this.settingsStore.subscribeHiddenTags((tags) => {
      this.applyExternalHiddenTags(tags);
    });

    this.nativeTagRenderer.setHiddenTags(this.store.getHiddenTags());
    this.nativeTagRenderer.start();
    this.nativeLists.start();
    void this.boards.start();
    void this.tagOrder.start().catch(() => {
      if (this.isRouteMounted) this.showToast(t('tags.error.order_load'), 'error');
    });
    this.scheduleDateRefresh();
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
        this.refreshNativeDates();
      },
      () => this.navigation.getActiveTab() !== null,
    );

    window.addEventListener('focus', this.handleWindowFocus);
    window.addEventListener('pagehide', this.flushChanges, true);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    void this.initSettings();

    if (!this.hasLoadedOnce) {
      void this.trySilentInitialLoad();
    }
  }

  private unmountFromPage(): void {
    if (!this.isRouteMounted) {
      return;
    }
    this.isRouteMounted = false;
    this.flushChanges();
    this.nativeActions.cancel();
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastEl?.remove();
    this.editor.dispose();
    this.columns.dispose();
    this.deletions.dispose();
    this.nativeLists.stop();
    this.domBridge.dispose();
    this.boards.stop();
    this.tagOrder.stop();
    if (this.midnightTimer !== null) window.clearTimeout(this.midnightTimer);
    this.midnightTimer = null;
    this.stopTagColors?.();
    this.stopTagColors = null;
    chrome.runtime.onMessage.removeListener(this.handleTaskChange);
    this.settingsLoaded = false;

    closeAllFloatingPopups();
    window.removeEventListener('focus', this.handleWindowFocus);
    window.removeEventListener('pagehide', this.flushChanges, true);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.stopNativeObserver?.();
    this.stopNativeObserver = null;

    this.unsubscribePopupTheme?.();
    this.unsubscribePopupTheme = null;

    this.unsubscribeStore?.();
    this.unsubscribeStore = null;

    this.unsubscribeSettings?.();
    this.unsubscribeSettings = null;

    this.unsubscribeHiddenTags?.();
    this.unsubscribeHiddenTags = null;
    this.settingsStore.stopSyncListener();

    this.nativeTagRenderer.stop();
    this.navigation.stop();
    this.teardownOverlay();
  }

  private async initSettings(): Promise<void> {
    const settings = await this.settingsStore.load();
    if (!this.isRouteMounted) {
      return;
    }
    this.settingsLoaded = true;
    this.applySettings(settings, false);
    const lastTab = await this.settingsStore.loadLastTab();
    if (!this.isRouteMounted) return;
    this.navigation.start(lastTab);

    if (settings.persistHiddenTags) {
      const savedHiddenTags = await this.settingsStore.loadHiddenTags();
      if (!this.isRouteMounted || !this.settingsStore.get().persistHiddenTags) {
        return;
      }
      this.applyHiddenTags(savedHiddenTags);
    }
  }

  private readonly handleTaskChange = (event: (BoardChangeEvent | TaskLoadProgress) & AccountBinding): void => {
    if (!this.isRouteMounted || !acceptsEvent(event)) return;
    if (event.type === 'TASK_LISTS_READY') {
      this.repository.applyProgress(event);
      return;
    }
    if (event.type === 'TASK_DELETED') {
      this.deletions.confirmExternal(event.listId, event.taskId);
      return;
    }
    if (event.type === 'LIST_RENAMED' || event.type === 'LIST_DELETED') {
      this.repository.applyRemovalOrRename(event);
      return;
    }
    if (event.type !== 'TAGS_CHANGED' && event.type !== 'TASKS_PATCHED') return;
    if (event.type === 'TAGS_CHANGED' && event.complete && !event.merged && event.to) {
      // Applying the change synchronously redraws the active view under the new tag name.
      for (const view of Object.values(this.views)) view.onTagRenamed(event.from, event.to);
    }
    const previous = this.repository.applyRemoteChanges(event);
    if (event.type === 'TASKS_PATCHED') {
      const stale = previous.filter(old => !old.parent &&
        this.store.getTaskById(old.listId, old.id)?.tags.join(',') !== old.tags.join(','));
      if (stale.length) this.nativeTagRenderer.reconcileBulkChange(stale);
      return;
    }
    if (previous.length) this.nativeTagRenderer.reconcileBulkChange(previous);
    this.lastTagSettingsChange = Date.now();
    closeAllFloatingPopups();
    this.nativeTagRenderer.setHiddenTags(this.store.getHiddenTags());
  };

  private applySettings(settings: ExtensionSettings, handlePersistTransition: boolean): void {
    const localeChanged = i18n.setLanguageSetting(settings.language, { includePageLocale: true });

    this.navigation.applySettings(settings);
    this.nativeLists.setEnabled(settings.tabActions.all.showColumnActions && !this.navigation.getActiveTab());

    this.nativeTagRenderer.setSettings({
      showNativeTags: settings.showNativeTags,
      showNativeTaskEditor: settings.showNativeTaskEditor,
      showNativeQuickDelete: settings.tabActions.all.showQuickDelete,
      showStarredTags: settings.showStarredTags,
      showNativeColumnCounts: settings.showNativeColumnCounts,
      showNativeListsToolbar: settings.showNativeListsToolbar,
    });

    const badgeSettings = {
      showListBadge: settings.showListBadge,
      showListBadgeIcon: settings.showListBadgeIcon,
    };
    for (const id of ['search', 'lists', 'tags'] as const) {
      this.views[id].setSettings({
        ...badgeSettings, ...settings.tabActions[id], grouping: BOARDS[id].grouping, showTags: true,
      });
    }
    this.views.starred.setSettings({
      ...badgeSettings, ...settings.tabActions.starred,
      grouping: settings.starredGrouping, showTags: settings.showStarredTags,
    });

    if (localeChanged) {
      closeAllFloatingPopups();
      this.navigation.refreshLocale();
      this.nativeTagRenderer.refreshLocale();
      this.nativeLists.refreshLocale();
      for (const view of Object.values(this.views)) view.refreshLocale();
      this.renderActiveView();
    }

    if (handlePersistTransition && !this.lastPersistHiddenTags && settings.persistHiddenTags) {
      const currentHidden = this.store.getHiddenTags();
      if (currentHidden.size > 0) {
        void this.settingsStore.saveHiddenTags(currentHidden);
      } else {
        void this.settingsStore.loadHiddenTags().then((savedHiddenTags) => {
          if (this.isRouteMounted && this.settingsStore.get().persistHiddenTags) {
            this.applyHiddenTags(savedHiddenTags);
          }
        });
      }
    }

    this.lastPersistHiddenTags = settings.persistHiddenTags;
  }

  private applyExternalHiddenTags(tags: string[]): void {
    if (!this.settingsStore.get().persistHiddenTags) {
      return;
    }
    this.applyHiddenTags(tags);
  }

  private applyHiddenTags(tags: string[]): void {
    this.store.setHiddenTags(new Set(tags));
    this.nativeTagRenderer.setHiddenTags(this.store.getHiddenTags());
    this.syncSidebarTags();
  }

  private refreshNativeDates(): void {
    // The native page exposes localized labels. Read exact dates from the API after edits.
    if (
      !this.hasLoadedOnce ||
      this.navigation.getActiveTab() !== null ||
      !usesTaskDates(this.boards.getSettings('native'))
    ) return;
    this.nativeChangedWhileAway = false;
    void this.repository.refreshAll(false, false, 'native').catch(() => { this.nativeChangedWhileAway = true; });
  }

  private async trySilentInitialLoad(): Promise<void> {
    try {
      await this.repository.refreshAll(false, true, 'initial');
      this.hasLoadedOnce = true;
      this.appState = { status: 'ready' };
    } catch {
      // Non-interactive background preload: silently fall back to DOM-discovered tags
      // until the user opens a custom tab and explicitly signs in.
      if (
        this.isRouteMounted &&
        this.navigation.getActiveTab() === null &&
        usesTaskDates(this.boards.getSettings('native'))
      ) {
        this.showToast(t('board.dates_unavailable'), 'error');
      }
    }
  }

  private handleTagToggle(tag: string): void {
    this.store.toggleTagVisibility(tag);
    const hiddenTags = this.store.getHiddenTags();
    this.nativeTagRenderer.setHiddenTags(hiddenTags);
    this.syncSidebarTags();
    if (this.settingsStore.get().persistHiddenTags) {
      void this.settingsStore.saveHiddenTags(hiddenTags);
    }
  }

  private syncSidebarTags(): void {
    const counts = new Map<string, number>();

    const snapshot = this.store.getSnapshot();
    if (snapshot.lastSyncedAt || snapshot.tasks.length) {
      for (const [tag, count] of this.store.getAllTagCounts()) {
        counts.set(tag, count);
      }
      for (const [tag, count] of this.domTagCounts) {
        if (!counts.has(tag)) {
          counts.set(tag, count);
        }
      }
    } else {
      for (const tag of this.store.getManualTags()) counts.set(tag, 0);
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

    const items: TagFilterItem[] = this.tagOrder.sorted(counts.keys()).map(tag => ({
      tag,
      activeCount: counts.get(tag)!,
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
    return this.tagOrder.sorted(tags);
  }

  private openCreator(context: TaskCreationContext, trigger: HTMLButtonElement): void {
    const tab = this.navigation.getActiveTab();
    if (!tab || tab !== context.boardId) return;
    const draft = createTaskDraft(
      context, this.store.getSnapshot().lists, this.store.getVisibleLists(), this.settingsStore.get().defaultListId,
    );
    if (!draft) {
      this.showToast(t('editor.noLists'), 'error');
      return;
    }
    this.editor.create(draft, trigger, created => {
      if (this.navigation.getActiveTab() !== tab || this.views[tab].isTaskVisible(created.listId, created.id)) return;
      this.showToast(t(tab === 'tags' && !created.tags.length ? 'editor.createdUntagged' : 'editor.createdHidden'));
    });
  }

  private async refreshNativeData(domListId?: string, traceId?: string): Promise<void> {
    // Special Google views can combine tasks from different lists.
    const scoped = domListId && domListId !== '~starred';
    const read = () => scoped ? this.repository.refreshNativeList(domListId, traceId)
      : this.repository.refreshAll(false, false, 'native', traceId);
    try {
      await read();
    } catch (error) {
      if (!(error instanceof RepositoryError) || error.code !== 'AUTH_REQUIRED') throw error;
      await this.repository.signIn();
      await read();
    }
    if (scoped) return;
    this.hasLoadedOnce = true;
    this.nativeChangedWhileAway = false;
    this.appState = { status: 'ready' };
  }

  private async refreshForNativeAction(domListId?: string, traceId?: string): Promise<boolean> {
    const log = logger.capture();
    try {
      await this.refreshNativeData(domListId, traceId);
      return true;
    } catch (error) {
      log.emit('ERROR', 'list.load', 'refresh_failed', { source: 'native' }, traceId);
      this.showToast(error instanceof Error ? error.message : t('service.error.sync_tasks'), 'error');
      return false;
    }
  }

  private changeNativeList(id: string, title: string, next: string | null): Promise<void> {
    return this.columns.changeNativeList(id, title, next, this.store.findListByDomId(id),
      () => this.isRouteMounted && this.navigation.getActiveTab() === null);
  }

  private async handleNativeTask(
    lookup: NativeTaskLookup, trigger: HTMLButtonElement, action: TaskEditTarget | 'delete',
  ): Promise<void> {
    const trace = action === 'delete' ? startDeleteTrace('native') : undefined;
    const opening = action !== 'delete' ? logger.startOperation('editor.open', { source: 'native' }) : undefined;
    const pending = this.nativeActions.begin(lookup, action);
    if (!pending) {
      trace?.event('duplicate');
      opening?.cancel();
      return;
    }
    try {
      // The trigger belongs to the child. Google can omit that row from a
      // subsequent list response after moving it to the completed section.
      const resolveTarget = (row = this.store.findNativeTaskById(lookup)) => {
        if (action !== 'parent') return row;
        if (row?.parent) return this.store.getParentTask(row);
        const link = this.nativeTagRenderer.parentLookup(lookup);
        const parent = link && this.store.findNativeTaskById(link);
        if (parent && !parent.parent && !this.store.isPendingDelete(parent)) return parent;
      };
      const source = this.store.findNativeTaskById(lookup);
      let task = resolveTarget(source);
      opening?.step(task ? 'cache_hit' : 'cache_miss');
      // The DOM changes before the debounced observer runs. Don't open a
      // stale checkbox or allow an edit against its pre-completion ETag.
      const statusChanged = source && (source.parent || action === 'delete') &&
        this.nativeTagRenderer.completionChanged(trigger, source);
      const needsRead = !task || statusChanged || (action === 'delete' && this.nativeChangedWhileAway);
      if (needsRead) {
        trace?.event('refresh');
        opening?.step('refresh');
        const read = this.nativeActions.refresh(lookup.domListId, opening?.id ?? trace?.id);
        const ready = action === 'delete' ? await read : await this.editor.waitForTask(read);
        if (!ready) {
          trace?.event('refresh_failed');
          opening?.cancel();
          return;
        }
        if (!pending.active()) {
          trace?.event('target_lost');
          return;
        }
        if (statusChanged && source.parent) await this.repository.reconcileNativeCompletion(source);
        task = resolveTarget();
      }
      // Google can reuse a card or switch boards while the user signs in.
      if (!pending.active() || this.navigation.getActiveTab() !== null) {
        trace?.event('target_lost');
        return;
      }
      if (!pending.matches(trigger)) {
        trace?.event('target_lost');
        opening?.step('target_lost');
        if (action === 'delete') this.showToast(t('task.delete.conflict'), 'error');
        return;
      }
      if (!task) {
        trace?.event('unavailable');
        opening?.fail();
        this.showToast(t(action === 'parent' ? 'editor.parentUnavailable' : 'editor.unavailable'), 'error');
        return;
      }
      if (action !== 'delete') {
        // A change elsewhere on the page shouldn't block a known card on a full sync.
        const { listId, id } = task;
        const refresh = !needsRead && this.nativeChangedWhileAway ? async () => {
          await this.refreshNativeData(lookup.domListId, opening?.id);
          // Revalidate the actual open editor, independently of Google's trigger row.
          return action === 'parent' ? this.store.getTopLevelTask(listId, id) : resolveTarget();
        } : undefined;
        opening?.step('render');
        this.editor.open(task, trigger, { refresh });
        opening?.finish({ subtask: !!task.parent });
      } else {
        const target = nativeDeleteTarget(source, task);
        if (!target || this.nativeTagRenderer.completionChanged(trigger, task)) {
          trace?.event('changed');
          this.showToast(t('task.delete.conflict'), 'error');
          return;
        }
        void this.taskService.deleteTask(target, trace).then(result => {
          if (!result.ok && this.isRouteMounted) this.showToast(result.message ?? t('service.error.delete_task'), 'error');
        });
      }
    } catch (error) {
      opening?.fail();
      throw error;
    } finally {
      opening?.cancel();
      pending.finish();
    }
  }

  private async handleNativeTagMutation(
    lookup: NativeTaskLookup,
    mode: 'add' | 'remove',
    tag: string,
  ): Promise<boolean> {
    const res = await this.taskService.changeNativeTag(
      lookup, mode, tag, this.nativeChangedWhileAway, () => this.nativeActions.refresh(lookup.domListId),
    );

    if (res.message) {
      this.showToast(res.message, res.ok ? 'info' : 'error');
    }

    return res.ok;
  }

  private readonly flushChanges = (): void => this.mutations.flushAll();

  private refreshSettings(): void {
    void this.send({ type: 'SYNC_SETTINGS' } satisfies BackgroundRequest).catch(() => {});
  }

  private readonly handleVisibilityChange = (): void => {
    if (!document.hidden) return this.refreshSettings();
    this.wasHidden = true;
    this.flushChanges();
  };

  private readonly handleWindowFocus = (): void => {
    const switchedTabs = this.wasHidden;
    this.wasHidden = false;
    if (this.navigation.getActiveTab() !== null && this.hasLoadedOnce) {
      // Closing the extension popup restores focus without hiding the document.
      // Its color or bulk change was already applied. Refresh after actual tab switches.
      if (!switchedTabs && !this.nativeChangedWhileAway &&
          Date.now() - this.lastTagSettingsChange < 15_000) return;
      void this.loadTasks(false, 'focus');
    } else {
      this.refreshNativeDates();
    }
  };

  private handleTabChange(tab: ExtensionTab): void {
    const switching = logger.startOperation('board.switch', { board: tab ?? 'native' });
    try {
      this.switchBoard(tab);
      switching.finish();
    } catch (error) {
      switching.fail();
      throw error;
    }
  }

  private switchBoard(tab: ExtensionTab): void {
    this.nativeActions.cancel();
    this.editor.cancelLoading();
    this.nativeLists.setEnabled(tab === null && this.settingsStore.get().tabActions.all.showColumnActions);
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
      void this.loadTasks(false, 'tab');
    } else {
      this.repository.syncStarredFromDom();
      this.renderActiveView();
    }

    if (tab === 'search') {
      requestAnimationFrame(() => {
        this.views.search.focusInput();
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

  private async loadTasks(showLoadingToast: boolean, reason: LoadReason): Promise<void> {
    if (this.loadingBarEl) {
      this.loadingBarEl.hidden = false;
    }
    if (!this.hasLoadedOnce) {
      this.appState = { status: 'loading' };
      this.renderActiveView();
    }

    try {
      await this.repository.refreshAll(false, !this.hasLoadedOnce, reason);
      this.hasLoadedOnce = true;
      const hadBanner = this.appState.status !== 'ready' && this.appState.status !== 'loading';
      this.appState = { status: 'ready' };
      // replaceAll has already notified the active board. Only a previous
      // error banner needs replacing after the status changes.
      if (hadBanner) this.renderActiveView();
      if (showLoadingToast) {
        this.showToast(t('service.toast.synced'), 'info');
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
          message: error instanceof Error ? error.message : t('service.error.load_tasks'),
        };
      }
      this.renderActiveView();
    } finally {
      if (this.loadingBarEl) {
        this.loadingBarEl.hidden = true;
      }
    }
  }

  private async handleSignIn(): Promise<void> {
    try {
      await this.repository.signIn();
      await this.loadTasks(false, 'sign_in');
    } catch (error) {
      const msg = error instanceof Error ? error.message : t('service.error.sign_in');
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
          void this.loadTasks(false, 'retry');
        },
      });
      this.viewSlotEl.replaceChildren(banner);
      return;
    }

    this.views[tab].update(this.viewSlotEl);
  }

  private showToast(message: string, tone: 'info' | 'error' = 'info'): void {
    if (!this.isRouteMounted) return;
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
  new AccountController(switched => new GoogleTasksTagsApp(switched)).start();
}
