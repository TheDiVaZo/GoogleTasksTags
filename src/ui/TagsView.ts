import type { TaskService } from '../data/TaskService';
import type { TaskStore } from '../data/TaskStore';
import { applyBoardView } from '../domain/BoardView';
import { TaskGroupingService } from '../domain/TaskGroupingService';
import { t } from '../i18n/i18n';
import type { TagsSortOrder } from '../settings/settingsSchema';
import { V1_TASK_CAPABILITIES } from '../shared/types';
import { BoardToolbar, type BoardToolbarOptions } from './BoardToolbar';
import { Icons } from './icons';
import { TaskColumn } from './TaskColumn';

export interface TagsViewSettings {
  tagsSortOrder: TagsSortOrder;
  showListBadge: boolean;
  showListBadgeIcon: boolean;
}

export interface TagsViewProps {
  board: BoardToolbarOptions;
  store: TaskStore;
  taskService: TaskService;
  onRefresh: () => void;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
}

/**
 * "Tasks by Tags" tab view:
 * Horizontal board of columns matching Google Tasks' "All tasks" view,
 * with one column per unique tag from parent tasks.
 */
export class TagsView {
  private readonly groupingService = new TaskGroupingService();
  private readonly controls: BoardToolbar;
  private readonly root: HTMLElement;
  private readonly toolbarStatus: HTMLElement;
  private readonly refreshBtn: HTMLButtonElement;
  private readonly boardHost: HTMLElement;
  private settings: TagsViewSettings = {
    tagsSortOrder: 'asc',
    showListBadge: true,
    showListBadgeIcon: true,
  };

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

    this.refreshBtn = document.createElement('button');
    this.refreshBtn.type = 'button';
    this.refreshBtn.className = 'gtt-icon-btn';
    this.refreshBtn.appendChild(Icons.refresh(18));
    this.refreshBtn.addEventListener('click', () => {
      this.props.onRefresh();
    });
    toolbar.appendChild(this.refreshBtn);

    this.root.appendChild(toolbar);
    this.controls = new BoardToolbar(props.board);
    this.root.appendChild(this.controls.getElement());

    this.boardHost = document.createElement('div');
    this.boardHost.className = 'gtt-tags-board';
    this.root.appendChild(this.boardHost);
    this.applyStaticTexts();
  }

  getElement(): HTMLElement {
    return this.root;
  }

  setSettings(settings: TagsViewSettings): void {
    const changed =
      this.settings.tagsSortOrder !== settings.tagsSortOrder ||
      this.settings.showListBadge !== settings.showListBadge ||
      this.settings.showListBadgeIcon !== settings.showListBadgeIcon;
    if (!changed) {
      return;
    }
    this.settings = { ...settings };
    if (this.root.isConnected) {
      this.update();
    }
  }

  refreshLocale(): void {
    this.applyStaticTexts();
    if (this.root.isConnected) {
      this.update();
    }
  }

  update(): void {
    this.controls.update();
    const tree = this.props.store.getTaskTree();
    const settings = this.props.board.getSettings();
    const query = this.props.board.getQuery();
    // Each tag column is a subsequence of the same sorted list, even for multi-tag cards.
    const matches = applyBoardView(tree, settings, query);
    const expanded = new Set(matches.filter(m => m.matchedInSubtask).map(m => m.node));
    const groups = this.groupingService.groupByTags(
      matches.map(m => m.node),
      this.settings.tagsSortOrder,
      settings.hideEmpty ? [] : tree,
    );
    const availableTags = Array.from(this.props.store.getAllTagCounts().keys());
    const availableLists = this.props.store.getSnapshot().lists;

    this.toolbarStatus.textContent = t('column.tags.count_title', { number: groups.length });

    if (groups.length === 0) {
      if (tree.some(node => node.task.tags.length) || query.trim() || settings.filters.children.length) {
        const message = document.createElement('div');
        message.className = 'gtt-empty-state';
        message.textContent = t('board.empty');
        this.boardHost.replaceChildren(message);
      } else {
        this.boardHost.replaceChildren(this.renderEmptyGuide());
      }
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const group of groups) {
      const column = new TaskColumn({
        columnKey: `tag:${group.tag}`,
        title: group.tag,
        items: group.nodes.map((node) => ({ node, forceExpandSubtasks: expanded.has(node) })),
        highlightQuery: query,
        capabilities: V1_TASK_CAPABILITIES,
        showListBadge: this.settings.showListBadge,
        showListBadgeIcon: this.settings.showListBadgeIcon,
        availableTags,
        availableLists,
        emptyMessage: t('board.empty'),
        variant: 'board',
        taskService: this.props.taskService,
        onNotify: this.props.onNotify,
      });
      fragment.appendChild(column.render());
    }

    this.boardHost.replaceChildren(fragment);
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
