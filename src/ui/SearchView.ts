import type { TaskService } from '../data/TaskService';
import type { TaskStore } from '../data/TaskStore';
import { TaskSearchService } from '../domain/TaskSearchService';
import { t } from '../i18n/i18n';
import { V1_TASK_CAPABILITIES } from '../shared/types';
import { Icons } from './icons';
import { TaskColumn } from './TaskColumn';

export interface SearchViewSettings {
  showListBadge: boolean;
  showListBadgeIcon: boolean;
}

export interface SearchViewProps {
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
  private readonly searchService = new TaskSearchService();
  private readonly completedExpandedState = new Map<string, boolean>();
  private readonly root: HTMLElement;
  private readonly inputEl: HTMLInputElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly refreshBtn: HTMLButtonElement;
  private readonly columnHost: HTMLElement;
  private query = '';
  private settings: SearchViewSettings = {
    showListBadge: true,
    showListBadgeIcon: true,
  };

  constructor(private readonly props: SearchViewProps) {
    this.root = document.createElement('div');
    this.root.className = 'gtt-search-view';

    const inner = document.createElement('div');
    inner.className = 'gtt-search-container';

    // Search bar directly above the column
    const searchBar = document.createElement('div');
    searchBar.className = 'gtt-search-bar';

    const searchIcon = document.createElement('span');
    searchIcon.className = 'gtt-search-icon';
    searchIcon.appendChild(Icons.filterSearch(20));
    searchBar.appendChild(searchIcon);

    this.inputEl = document.createElement('input');
    this.inputEl.type = 'text';
    this.inputEl.className = 'gtt-search-input';
    this.inputEl.addEventListener('input', () => {
      this.query = this.inputEl.value;
      this.clearBtn.hidden = this.query.length === 0;
      this.renderColumn();
    });
    this.inputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.query.length > 0) {
        this.clearQuery();
      }
    });
    searchBar.appendChild(this.inputEl);

    this.clearBtn = document.createElement('button');
    this.clearBtn.type = 'button';
    this.clearBtn.className = 'gtt-icon-btn gtt-search-clear';
    this.clearBtn.hidden = true;
    this.clearBtn.appendChild(Icons.close(18));
    this.clearBtn.addEventListener('click', () => {
      this.clearQuery();
      this.inputEl.focus();
    });
    searchBar.appendChild(this.clearBtn);

    this.refreshBtn = document.createElement('button');
    this.refreshBtn.type = 'button';
    this.refreshBtn.className = 'gtt-icon-btn';
    this.refreshBtn.appendChild(Icons.refresh(18));
    this.refreshBtn.addEventListener('click', () => {
      this.props.onRefresh();
    });
    searchBar.appendChild(this.refreshBtn);

    inner.appendChild(searchBar);

    this.columnHost = document.createElement('div');
    this.columnHost.className = 'gtt-search-column-host';
    inner.appendChild(this.columnHost);

    this.root.appendChild(inner);
    this.applyStaticTexts();
  }

  getElement(): HTMLElement {
    return this.root;
  }

  focusInput(): void {
    this.inputEl.focus();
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
    this.applyStaticTexts();
    if (this.root.isConnected) {
      this.renderColumn();
    }
  }

  update(): void {
    this.renderColumn();
  }

  private applyStaticTexts(): void {
    this.inputEl.placeholder = t('search.placeholder');
    this.inputEl.setAttribute('aria-label', t('search.input_aria'));
    this.clearBtn.title = t('search.clear');
    this.clearBtn.setAttribute('aria-label', t('search.clear'));
    this.refreshBtn.title = t('search.refresh_title');
    this.refreshBtn.setAttribute('aria-label', t('search.refresh_aria'));
  }

  private clearQuery(): void {
    this.query = '';
    this.inputEl.value = '';
    this.clearBtn.hidden = true;
    this.renderColumn();
  }

  private renderColumn(): void {
    const tree = this.props.store.getTaskTree();
    const matches = this.searchService.search(tree, this.query);
    const availableTags = Array.from(this.props.store.getAllTagCounts().keys());
    const availableLists = this.props.store.getSnapshot().lists;

    const trimmed = this.query.trim();
    const column = new TaskColumn({
      columnKey: 'search-results',
      title: trimmed ? t('search.title.results') : t('search.title.all'),
      items: matches.map((m) => ({
        node: m.node,
        forceExpandSubtasks: m.matchedInSubtask,
      })),
      capabilities: V1_TASK_CAPABILITIES,
      highlightQuery: this.query,
      showListBadge: this.settings.showListBadge,
      showListBadgeIcon: this.settings.showListBadgeIcon,
      availableTags,
      availableLists,
      emptyMessage: trimmed
        ? t('search.empty.results', { query: trimmed })
        : t('search.empty.no_tasks'),
      variant: 'single',
      completedExpandedState: this.completedExpandedState,
      taskService: this.props.taskService,
      onNotify: this.props.onNotify,
    });

    this.columnHost.replaceChildren(column.render());
  }
}
