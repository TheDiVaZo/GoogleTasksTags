import type { TaskService } from '../data/TaskService';
import type { TaskStore } from '../data/TaskStore';
import { TaskSearchService } from '../domain/TaskSearchService';
import { V1_TASK_CAPABILITIES } from '../shared/types';
import { Icons } from './icons';
import { TaskColumn } from './TaskColumn';

export interface SearchViewProps {
  store: TaskStore;
  taskService: TaskService;
  onRefresh: () => void;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
}

/**
 * "Фильтр задач" tab view:
 * - Search bar fixed directly above the column (always accessible while scrolling).
 * - Single dynamic-height column matching Google Tasks' "Помеченные" layout.
 * - Live case-insensitive substring search with yellow highlighting.
 */
export class SearchView {
  private readonly searchService = new TaskSearchService();
  private readonly completedExpandedState = new Map<string, boolean>();
  private readonly root: HTMLElement;
  private readonly inputEl: HTMLInputElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly columnHost: HTMLElement;
  private query = '';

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
    this.inputEl.placeholder = 'Поиск по задачам, описаниям, тегам и подзадачам...';
    this.inputEl.setAttribute('aria-label', 'Поиск задач');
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
    this.clearBtn.title = 'Очистить поиск';
    this.clearBtn.setAttribute('aria-label', 'Очистить поиск');
    this.clearBtn.hidden = true;
    this.clearBtn.appendChild(Icons.close(18));
    this.clearBtn.addEventListener('click', () => {
      this.clearQuery();
      this.inputEl.focus();
    });
    searchBar.appendChild(this.clearBtn);

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'gtt-icon-btn';
    refreshBtn.title = 'Обновить задачи из Google Tasks';
    refreshBtn.setAttribute('aria-label', 'Обновить задачи');
    refreshBtn.appendChild(Icons.refresh(18));
    refreshBtn.addEventListener('click', () => {
      this.props.onRefresh();
    });
    searchBar.appendChild(refreshBtn);

    inner.appendChild(searchBar);

    this.columnHost = document.createElement('div');
    this.columnHost.className = 'gtt-search-column-host';
    inner.appendChild(this.columnHost);

    this.root.appendChild(inner);
  }

  getElement(): HTMLElement {
    return this.root;
  }

  focusInput(): void {
    this.inputEl.focus();
  }

  update(): void {
    this.renderColumn();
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
      title: trimmed ? 'Результаты поиска' : 'Все задачи',
      items: matches.map((m) => ({
        node: m.node,
        forceExpandSubtasks: m.matchedInSubtask,
      })),
      capabilities: V1_TASK_CAPABILITIES,
      highlightQuery: this.query,
      showListBadge: true,
      availableTags,
      availableLists,
      emptyMessage: trimmed
        ? `По запросу «${trimmed}» ничего не найдено.`
        : 'Задач пока нет.',
      variant: 'single',
      completedExpandedState: this.completedExpandedState,
      taskService: this.props.taskService,
      onNotify: this.props.onNotify,
    });

    this.columnHost.replaceChildren(column.render());
  }
}
