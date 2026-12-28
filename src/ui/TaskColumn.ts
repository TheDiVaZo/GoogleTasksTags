import type { TaskService } from '../data/TaskService';
import type { SortGroup } from '../domain/BoardSorting';
import { t } from '../i18n/i18n';
import type { GoogleTaskList, TaskActionCapabilities, TaskTreeNode } from '../shared/types';
import { TaskCard, type TaskEditHandler } from './TaskCard';
import type { SubtaskFolds } from './SubtaskFolds';
import { createGrip } from './tabReorder';
import { columnActions } from './ColumnActions';
import type { ColumnTarget } from './ColumnManager';
import { bindTagColor } from './tagColors';
import { renderSortGroup } from './TaskSortGroup';

export interface TaskColumnProps {
  columnKey: string;
  title: string;
  hiddenTitle?: boolean;
  createButton: HTMLButtonElement;
  nodes: readonly TaskTreeNode[];
  groups?: readonly SortGroup[];
  expandedSubtasks: ReadonlySet<TaskTreeNode>;
  subtaskFolds: SubtaskFolds;
  collapsedGroups: Set<string>;
  capabilities: TaskActionCapabilities;
  highlightQuery?: string;
  showListBadge?: boolean;
  showListBadgeIcon?: boolean;
  showTags: boolean;
  availableTags: string[];
  availableLists: GoogleTaskList[];
  emptyMessage: string;
  singleColumn: boolean;
  tag?: string;
  reorderTags: boolean;
  taskService: TaskService;
  onEdit: TaskEditHandler;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
  target?: ColumnTarget;
  onColumnChange: (target: ColumnTarget, title: string | null) => void;
}

/**
 * Reusable task column component matching Google Tasks card columns.
 * Grows dynamically with task count up to the available height, then scrolls internally.
 * Preserves the board order for both active and completed tasks.
 */
export class TaskColumn {
  readonly body = document.createElement('div');

  constructor(private readonly props: TaskColumnProps) {}

  render(): HTMLElement {
    const {
      columnKey,
      title,
      nodes, groups, expandedSubtasks, collapsedGroups,
      capabilities,
      highlightQuery = '',
      showListBadge = true,
      showListBadgeIcon = true,
      availableTags,
      availableLists,
      emptyMessage,
      singleColumn,
      tag,
      taskService,
      onEdit,
      onNotify,
      target, onColumnChange,
    } = this.props;

    const section = document.createElement('section');
    section.className =
      singleColumn ? 'gtt-column gtt-column-single' : 'gtt-column gtt-column-board';

    // Header
    const header = document.createElement('header');
    header.className = 'gtt-column-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'gtt-column-title-wrap';

    if (tag && this.props.reorderTags) {
      section.setAttribute('data-gtt-tag-column', tag);
      titleWrap.appendChild(createGrip('column', t('column.moveTag', { tag })));
    }

    const heading = document.createElement('h2');
    heading.className = 'gtt-column-title';
    heading.textContent = title;
    if (this.props.hiddenTitle) heading.classList.add('gtt-hidden-title');
    else if (tag) bindTagColor(heading, tag);
    titleWrap.appendChild(heading);

    const countBadge = document.createElement('span');
    countBadge.className = 'gtt-column-count';
    countBadge.textContent = String(nodes.length);
    titleWrap.appendChild(countBadge);

    header.appendChild(titleWrap);
    if (target) {
      header.classList.add('gtt-column-actions-host');
      header.append(columnActions({
        kind: target.kind, title, heading,
        onRename: next => onColumnChange(target, next),
        onDelete: target.kind === 'tag' || target.isDefault === false
          ? () => onColumnChange(target, null) : undefined,
      }));
    }
    section.append(header, this.props.createButton);

    // Scrollable body
    const { body } = this;
    body.className = 'gtt-column-body';

    const renderCards = (rows: readonly TaskTreeNode[]): HTMLElement => {
      const list = document.createElement('div');
      list.className = 'gtt-task-list';
      for (const node of rows) {
        const card = new TaskCard({
          columnKey,
          node,
          capabilities,
          highlightQuery,
          forceExpandSubtasks: expandedSubtasks.has(node),
          subtaskFolds: this.props.subtaskFolds,
          showListBadge,
          showListBadgeIcon,
          showTags: this.props.showTags,
          availableTags,
          availableLists,
          taskService,
          onEdit,
          onNotify,
        });
        list.appendChild(card.render());
      }
      return list;
    };

    if (!nodes.length) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'gtt-empty-state';
      emptyEl.textContent = emptyMessage;
      body.appendChild(emptyEl);
    } else if (groups) {
      for (const group of groups) {
        body.append(renderSortGroup(group, renderCards(group.nodes), columnKey, tag, collapsedGroups));
      }
    } else {
      body.appendChild(renderCards(nodes));
    }

    section.appendChild(body);
    return section;
  }
}
