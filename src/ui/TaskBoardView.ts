import type { TaskService } from '../data/TaskService';
import type { TaskStore } from '../data/TaskStore';
import { BOARDS, type BoardGrouping } from '../domain/BoardDefinitions';
import { countFilters, filterBoardView, type BoardSettings } from '../domain/BoardView';
import { sortColumn } from '../domain/BoardSorting';
import type { TaskCreationContext } from '../domain/TaskCreation';
import { TaskGroupingService } from '../domain/TaskGroupingService';
import { t } from '../i18n/i18n';
import { logger } from '../shared/Logger';
import { V1_TASK_CAPABILITIES, type TaskTreeNode } from '../shared/types';
import { BoardToolbar, type BoardToolbarOptions } from './BoardToolbar';
import { BoardScroll } from './BoardScroll';
import { SubtaskFolds } from './SubtaskFolds';
import { Icons } from './icons';
import type { ColumnTarget } from './ColumnManager';
import type { TaskEditHandler } from './TaskCard';
import { TaskColumn } from './TaskColumn';
import { bindTagColumnReorder } from './tabReorder';

interface BoardDisplay {
  showListBadge: boolean;
  showListBadgeIcon: boolean;
  showTags: boolean;
  showQuickDelete: boolean;
  showColumnActions: boolean;
  grouping: BoardGrouping;
}

interface TaskBoardProps {
  board: BoardToolbarOptions;
  store: TaskStore;
  taskService: TaskService;
  onCreate: (context: TaskCreationContext, trigger: HTMLButtonElement) => void;
  onEdit: TaskEditHandler;
  onTagMove: (from: string, to: string) => void;
  onColumnChange: (target: ColumnTarget, title: string | null) => void;
  onRefresh: () => void;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
}

interface Column {
  key: string;
  title: string;
  hiddenTitle?: boolean;
  tag?: string;
  target?: ColumnTarget;
  nodes: TaskTreeNode[];
}

/** Each workspace owns its search and rules. Grouping changes only its layout. */
export class TaskBoardView {
  private readonly groupingService = new TaskGroupingService();
  private readonly root = document.createElement('div');
  private readonly toolbarStatus = document.createElement('span');
  private readonly refreshBtn = document.createElement('button');
  private readonly boardHost = document.createElement('div');
  private readonly scroll = new BoardScroll(this.boardHost);
  private lastQuery = '';
  private lastGrouping?: BoardGrouping;
  // Each view survives tab switches. Collapse choices never enter saved board settings.
  private readonly collapsedGroups = new Set<string>();
  private readonly subtaskFolds = new SubtaskFolds();
  private controls: BoardToolbar;
  private display: BoardDisplay;

  constructor(private readonly props: TaskBoardProps) {
    this.display = {
      grouping: BOARDS[props.board.id].grouping,
      showListBadge: true, showListBadgeIcon: true, showTags: true,
      showQuickDelete: true, showColumnActions: true,
    };
    if (props.board.id === 'tags' || props.board.id === 'starred') {
      bindTagColumnReorder(this.boardHost, props.onTagMove);
    }
    this.refreshBtn.type = 'button';
    this.refreshBtn.className = 'gtt-icon-btn';
    this.refreshBtn.append(Icons.refresh(18));
    this.refreshBtn.addEventListener('click', props.onRefresh);
    this.toolbarStatus.className = 'gtt-tags-toolbar-status';
    this.controls = this.mountLayout();
    this.applyStaticTexts();
  }

  onTagRenamed(from: string, to: string): void {
    if (this.lastGrouping === 'tags') this.scroll.renameColumn('tag:' + from, 'tag:' + to);
  }

  isTaskVisible(listId: string, taskId: string): boolean {
    return !!this.boardHost.querySelector(
      `[data-gtt-list-id="${CSS.escape(listId)}"][data-gtt-task-id="${CSS.escape(taskId)}"]`,
    );
  }

  focusInput(): void {
    this.controls.focusInput();
  }

  setSettings(display: BoardDisplay): void {
    const previous = this.display;
    if (previous.grouping === display.grouping && previous.showTags === display.showTags &&
        previous.showQuickDelete === display.showQuickDelete &&
        previous.showColumnActions === display.showColumnActions &&
        previous.showListBadge === display.showListBadge &&
        previous.showListBadgeIcon === display.showListBadgeIcon) return;

    this.display = display;
    if (previous.grouping !== display.grouping) {
      this.controls.close();
      this.controls.dispose();
      this.controls = this.mountLayout();
    }
    if (this.root.isConnected) this.update();
  }

  refreshLocale(): void {
    this.applyStaticTexts();
    if (this.root.isConnected) this.update();
  }

  private mountLayout(): BoardToolbar {
    const { grouping } = this.display;
    const single = grouping === 'single';
    const controls = new BoardToolbar({
      ...this.props.board, singleColumn: single,
      onRefresh: single ? this.props.onRefresh : undefined,
    });
    this.root.className = (single ? 'gtt-single-view' : 'gtt-grouped-view') + ' gtt-' + this.props.board.id + '-view';
    this.boardHost.className = single ? 'gtt-search-column-host' : 'gtt-board-columns';
    if (single) {
      const inner = document.createElement('div');
      inner.className = 'gtt-search-container';
      inner.append(controls.getElement(), this.boardHost);
      this.root.replaceChildren(inner);
    } else {
      const header = document.createElement('div');
      header.className = 'gtt-tags-toolbar';
      const heading = document.createElement('div');
      heading.className = 'gtt-tags-toolbar-left';
      const icon = document.createElement('span');
      icon.className = 'gtt-tags-toolbar-icon';
      icon.append(grouping === 'tags' ? Icons.labelTag(18) : Icons.list(18));
      heading.append(icon, this.toolbarStatus);
      header.append(heading, this.refreshBtn);
      this.root.replaceChildren(header, controls.getElement(), this.boardHost);
    }
    return controls;
  }

  update(slot?: HTMLElement): void {
    // Settings can change behind a native tab. Hidden columns have no scroll range.
    if (!slot && this.root.isConnected && this.root.closest('[hidden]')) return;
    // Keep an active drag or rename alive if a previous write finishes mid-interaction.
    const editing = this.boardHost.querySelector('.gtt-column-name-input:focus, .gtt-subtask-row[data-gtt-dragging]');
    if (editing) {
      editing.addEventListener(editing.matches('input') ? 'blur' : 'dragend', this.updateAfterInteraction, { once: true });
      return;
    }
    const render = logger.startOperation('board.render', { source: 'board', board: this.props.board.id });
    try {
      render.finish(this.renderBoard(slot));
    } catch (error) {
      render.fail();
      throw error;
    }
  }

  private renderBoard(slot?: HTMLElement): { columns: number; tasks: number } {
    const mounting = slot && slot.firstElementChild !== this.root;
    if (!mounting) this.scroll.capture();
    this.controls.update();
    const { board, store } = this.props;
    const settings = board.getSettings();
    const tree = store.getTaskTree(settings.showHiddenTasks);
    const query = board.getQuery();
    this.subtaskFolds.beginRender(query, settings.filters);
    const resetScroll = this.lastQuery !== query || this.lastGrouping !== this.display.grouping;
    this.lastQuery = query;
    this.lastGrouping = this.display.grouping;
    const matches = filterBoardView(tree, settings, BOARDS[board.id].systemFilters(query));
    const expanded = new Set(matches.filter(m => m.matchedInSubtask).map(m => m.node));
    const filtered = !!query.trim() || countFilters(settings.filters) > 0;
    const nodes = matches.map(m => m.node);
    const columns = this.columns(nodes, settings, filtered);
    const emptyMessage = this.emptyMessage(query.trim(), filtered, tree.length);

    if (this.display.grouping !== 'single') {
      const key = this.display.grouping === 'tags' ? 'column.tags.count_title' : 'column.list.count_title';
      this.toolbarStatus.textContent = t(key, { number: columns.length });
    }
    // Detached elements cannot scroll. Mount before restoring this board's positions.
    if (mounting) slot.replaceChildren(this.root);
    if (!columns.length) {
      const showGuide = board.id === 'tags' && !filtered && !tree.some(node => node.task.tags.length);
      const empty = showGuide ? this.renderEmptyGuide() : document.createElement('div');
      if (!showGuide) {
        empty.className = 'gtt-empty-state';
        empty.textContent = emptyMessage;
      }
      empty.append(this.createTaskButton());
      this.scroll.replace(empty, new Map(), true);
      return { columns: 0, tasks: 0 };
    }

    const availableTags = Array.from(store.getAllTagCounts().keys());
    // The list picker must still offer lists hidden in the sidebar.
    const availableLists = store.getSnapshot().lists;
    const fragment = document.createDocumentFragment();
    const bodies = new Map<string, HTMLElement>();
    const reorderTags = (board.id === 'tags' || board.id === 'starred') &&
      columns.filter(column => column.tag !== undefined).length > 1;
    // A task in multiple tag columns produces a card in each of them.
    let cards = 0;
    for (const group of columns) {
      const { key, title, tag, nodes } = group;
      cards += nodes.length;
      const column = new TaskColumn({
        columnKey: board.id + ':' + this.display.grouping + ':' + key,
        title, tag, reorderTags, hiddenTitle: group.hiddenTitle,
        target: this.display.showColumnActions ? group.target : undefined,
        onColumnChange: this.props.onColumnChange,
        createButton: this.createTaskButton(group),
        // In a tag column the sort key contains just the other tags on each task.
        ...sortColumn(nodes, settings, tag),
        expandedSubtasks: expanded,
        subtaskFolds: this.subtaskFolds,
        collapsedGroups: this.collapsedGroups,
        highlightQuery: query,
        capabilities: { ...V1_TASK_CAPABILITIES, canDelete: this.display.showQuickDelete },
        showListBadge: this.display.showListBadge,
        showListBadgeIcon: this.display.showListBadgeIcon,
        showTags: this.display.showTags,
        availableTags, availableLists, emptyMessage,
        singleColumn: this.display.grouping === 'single',
        taskService: this.props.taskService,
        onEdit: this.props.onEdit,
        onNotify: this.props.onNotify,
      });
      fragment.append(column.render());
      bodies.set(key, column.body);
    }
    // A move can finish after the user has started typing the next subtask.
    // Keep each live form in the same copy of the parent across a redraw.
    const active = document.activeElement as HTMLElement | null;
    for (const form of this.boardHost.querySelectorAll<HTMLFormElement>('.gtt-subtask-form')) {
      const key = form.parentElement?.dataset.gttSubtaskSlot;
      if (key) fragment.querySelector(`[data-gtt-subtask-slot="${CSS.escape(key)}"]`)?.appendChild(form);
    }
    // Keep moving the same child with repeated arrow keys in the same column.
    const grip = active && this.boardHost.contains(active) && active.matches(':focus-visible')
      ? active.getAttribute('data-gtt-subtask-grip') : null;
    this.scroll.replace(fragment, bodies, resetScroll);
    if (active && this.boardHost.contains(active)) {
      active.focus({ preventScroll: true });
    } else if (grip) {
      const handle = this.boardHost.querySelector<HTMLElement>(`[data-gtt-subtask-grip="${CSS.escape(grip)}"]`);
      handle?.focus({ preventScroll: true });
      handle?.closest('.gtt-subtask-row')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    return { columns: columns.length, tasks: cards };
  }

  private readonly updateAfterInteraction = (): void => {
    queueMicrotask(() => { if (this.root.isConnected) this.update(); });
  };

  private createTaskButton(column?: Column): HTMLButtonElement {
    const context: TaskCreationContext = { boardId: this.props.board.id };
    if (column && this.display.grouping === 'lists') context.listId = column.key;
    if (column?.tag) context.tag = column.tag;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'gtt-create-task';
    button.setAttribute('aria-haspopup', 'dialog');
    if (column) button.setAttribute('aria-description', column.title);
    button.append(Icons.addTask(), t('board.addTask'));
    button.addEventListener('click', event => {
      event.stopPropagation();
      this.props.onCreate(context, button);
    });
    return button;
  }

  private columns(nodes: TaskTreeNode[], settings: BoardSettings, filtered: boolean): Column[] {
    const { hideEmpty, showHiddenTasks } = settings;
    const { board, store } = this.props;
    switch (this.display.grouping) {
      case 'single': {
        const title = board.id === 'starred' ? t('nav.tab.starred')
          : t(filtered ? 'search.title.results' : 'search.title.all');
        return [{ key: 'single', title, nodes }];
      }
      case 'lists':
        return this.groupingService.groupByLists(nodes, store.getVisibleLists(showHiddenTasks), hideEmpty)
          .map(({ list, nodes }) => ({
            key: list.id, title: list.title || t('task.default_list'), nodes,
            hiddenTitle: showHiddenTasks && (hideEmpty
              ? nodes.every(node => node.hiddenBySidebar) : store.isListHiddenBySidebar(list.id)),
            target: { ...list, kind: 'list' },
          }));
      case 'tags':
        return this.groupingService.groupByTags(nodes, {
          tagOrder: board.getTags(),
          includeUntagged: board.id === 'starred',
          emptyColumns: hideEmpty ? undefined : {
            tasks: store.getDisplaySnapshot().tasks,
            manualTags: store.getManualTags(),
            hiddenTags: store.getHiddenTags(),
            showHiddenTasks,
          },
        }).map(({ tag, nodes, hiddenBySidebar: hiddenTitle }) => tag === null
          ? { key: 'untagged', title: t('starred.untagged'), nodes, hiddenTitle }
          : { key: 'tag:' + tag, title: tag, tag, nodes, hiddenTitle, target: { kind: 'tag', title: tag } });
    }
  }

  private emptyMessage(query: string, filtered: boolean, total: number): string {
    if (this.props.board.id === 'starred' && !filtered) return t('starred.empty');
    if (this.props.board.id === 'search') {
      if (query) return t('search.empty.results', { query });
      if (!filtered && !total) return t('search.empty.no_tasks');
    }
    return t('board.empty');
  }

  private applyStaticTexts(): void {
    this.refreshBtn.title = t('search.refresh_title');
    this.refreshBtn.setAttribute('aria-label', t('search.refresh_aria'));
  }

  private renderEmptyGuide(): HTMLElement {
    const card = document.createElement('div');
    card.className = 'gtt-empty-guide';

    const icon = document.createElement('div');
    icon.className = 'gtt-empty-guide-icon';
    icon.appendChild(Icons.labelTag(32));
    card.appendChild(icon);

    const title = document.createElement('h3');
    title.className = 'gtt-empty-guide-title';
    title.textContent = t('tags_view.empty_guide.title');
    card.appendChild(title);

    const desc = document.createElement('p');
    desc.className = 'gtt-empty-guide-desc';
    desc.textContent = t('tags_view.empty_guide.desc');
    card.appendChild(desc);

    const code = document.createElement('code');
    code.className = 'gtt-empty-guide-code';
    code.textContent = ':tags:priority-one,type-main_work';
    card.appendChild(code);

    return card;
  }
}
