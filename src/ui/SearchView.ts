import { BOARDS } from '../domain/BoardDefinitions';
import type { TaskService } from '../data/TaskService';
import type { TaskStore } from '../data/TaskStore';
import { applyBoardView, countFilters } from '../domain/BoardView';
import { t } from '../i18n/i18n';
import { V1_TASK_CAPABILITIES } from '../shared/types';
import { BoardToolbar, type BoardToolbarOptions } from './BoardToolbar';
import { TaskColumn } from './TaskColumn';

export interface SearchViewSettings {
  showListBadge: boolean;
  showListBadgeIcon: boolean;
}

export interface SearchViewProps {
  board: BoardToolbarOptions;
  store: TaskStore;
  taskService: TaskService;
  onRefresh: () => void;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
}

/**
 * "Task Filter" tab view:
 * - Search bar fixed directly above the column (always accessible while scrolling).
 * - Single dynamic-height column matching Google Tasks' "Starred" layout.
 * - Live case-insensitive substring search with yellow highlighting.
 */
export class SearchView {
  private readonly root: HTMLElement;
  private readonly toolbar: BoardToolbar;
  private readonly columnHost: HTMLElement;
  private settings: SearchViewSettings = {
    showListBadge: true,
    showListBadgeIcon: true,
  };

  constructor(private readonly props: SearchViewProps) {
    this.root = document.createElement('div');
    this.root.className = 'gtt-search-view';

    const inner = document.createElement('div');
    inner.className = 'gtt-search-container';

    this.toolbar = new BoardToolbar({
      ...props.board,
      singleColumn: true,
      onRefresh: props.onRefresh,
    });
    inner.appendChild(this.toolbar.getElement());

    this.columnHost = document.createElement('div');
    this.columnHost.className = 'gtt-search-column-host';
    inner.appendChild(this.columnHost);

    this.root.appendChild(inner);
  }

  getElement(): HTMLElement {
    return this.root;
  }

  focusInput(): void {
    this.toolbar.focusInput();
  }

  setSettings(settings: SearchViewSettings): void {
    const changed =
      this.settings.showListBadge !== settings.showListBadge ||
      this.settings.showListBadgeIcon !== settings.showListBadgeIcon;
    if (!changed) {
      return;
    }
    this.settings = { ...settings };
    if (this.root.isConnected) {
      this.renderColumn();
    }
  }

  refreshLocale(): void {
    this.toolbar.update();
    if (this.root.isConnected) {
      this.renderColumn();
    }
  }

  update(): void {
    this.toolbar.update();
    this.renderColumn();
  }

  private renderColumn(): void {
    const tree = this.props.store.getTaskTree();
    const query = this.props.board.getQuery();
    const settings = this.props.board.getSettings();
    const matches = applyBoardView(tree, settings, BOARDS[this.props.board.id].systemFilters(query));
    const availableTags = Array.from(this.props.store.getAllTagCounts().keys());
    const availableLists = this.props.store.getSnapshot().lists;

    const trimmed = query.trim();
    const filtered = countFilters(settings.filters) > 0;
    const column = new TaskColumn({
      columnKey: 'search-results',
      title: trimmed || filtered ? t('search.title.results') : t('search.title.all'),
      items: matches.map((m) => ({
        node: m.node,
        forceExpandSubtasks: m.matchedInSubtask,
      })),
      capabilities: V1_TASK_CAPABILITIES,
      highlightQuery: query,
      showListBadge: this.settings.showListBadge,
      showListBadgeIcon: this.settings.showListBadgeIcon,
      availableTags,
      availableLists,
      emptyMessage: trimmed
        ? t('search.empty.results', { query: trimmed })
        : filtered || tree.length ? t('board.empty') : t('search.empty.no_tasks'),
      variant: 'single',
      taskService: this.props.taskService,
      onNotify: this.props.onNotify,
    });

    this.columnHost.replaceChildren(column.render());
  }
}
