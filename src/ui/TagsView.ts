import type { TaskService } from '../data/TaskService';
import type { TaskStore } from '../data/TaskStore';
import { TaskGroupingService } from '../domain/TaskGroupingService';
import { V1_TASK_CAPABILITIES } from '../shared/types';
import { Icons } from './icons';
import { TaskColumn } from './TaskColumn';

export interface TagsViewProps {
  store: TaskStore;
  taskService: TaskService;
  onRefresh: () => void;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
}

/**
 * "Задачи по тегам" tab view:
 * Horizontal board of columns matching Google Tasks' "Все задачи" view,
 * with one column per unique tag from parent tasks.
 */
export class TagsView {
  private readonly groupingService = new TaskGroupingService();
  private readonly completedExpandedState = new Map<string, boolean>();
  private readonly root: HTMLElement;
  private readonly toolbarStatus: HTMLElement;
  private readonly boardHost: HTMLElement;

  constructor(private readonly props: TagsViewProps) {
    this.root = document.createElement('div');
    this.root.className = 'gtt-tags-view';

    const toolbar = document.createElement('div');
    toolbar.className = 'gtt-tags-toolbar';

    const headingGroup = document.createElement('div');
    headingGroup.className = 'gtt-tags-toolbar-left';

    const iconWrap = document.createElement('span');
    iconWrap.className = 'gtt-tags-toolbar-icon';
    iconWrap.appendChild(Icons.labelTag(18));
    headingGroup.appendChild(iconWrap);

    this.toolbarStatus = document.createElement('span');
    this.toolbarStatus.className = 'gtt-tags-toolbar-status';
    headingGroup.appendChild(this.toolbarStatus);
    toolbar.appendChild(headingGroup);

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'gtt-icon-btn';
    refreshBtn.title = 'Обновить задачи из Google Tasks';
    refreshBtn.setAttribute('aria-label', 'Обновить задачи');
    refreshBtn.appendChild(Icons.refresh(18));
    refreshBtn.addEventListener('click', () => {
      this.props.onRefresh();
    });
    toolbar.appendChild(refreshBtn);

    this.root.appendChild(toolbar);

    this.boardHost = document.createElement('div');
    this.boardHost.className = 'gtt-tags-board';
    this.root.appendChild(this.boardHost);
  }

  getElement(): HTMLElement {
    return this.root;
  }

  update(): void {
    const tree = this.props.store.getTaskTree();
    const groups = this.groupingService.groupByTags(tree);
    const availableTags = Array.from(this.props.store.getAllTagCounts().keys());
    const availableLists = this.props.store.getSnapshot().lists;

    this.toolbarStatus.textContent =
      groups.length > 0 ? `Теги: ${groups.length}` : 'Задачи по тегам';

    if (groups.length === 0) {
      this.boardHost.replaceChildren(this.renderEmptyGuide());
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const group of groups) {
      const column = new TaskColumn({
        columnKey: `tag:${group.tag}`,
        title: group.tag,
        items: group.nodes.map((node) => ({ node })),
        capabilities: V1_TASK_CAPABILITIES,
        showListBadge: true,
        availableTags,
        availableLists,
        emptyMessage: 'Нет задач с этим тегом.',
        variant: 'board',
        completedExpandedState: this.completedExpandedState,
        taskService: this.props.taskService,
        onNotify: this.props.onNotify,
      });
      fragment.appendChild(column.render());
    }

    this.boardHost.replaceChildren(fragment);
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
    title.textContent = 'Задачи с тегами не найдены';
    card.appendChild(title);

    const desc = document.createElement('p');
    desc.className = 'gtt-empty-guide-desc';
    desc.textContent =
      'Добавьте теги в описание любой родительской задачи Google Tasks в формате:';
    card.appendChild(desc);

    const code = document.createElement('code');
    code.className = 'gtt-empty-guide-code';
    code.textContent = ':tags:priority-one,type-main_work';
    card.appendChild(code);

    return card;
  }
}
