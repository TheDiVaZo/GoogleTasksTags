import type { TaskService } from '../data/TaskService';
import type { GoogleTaskList, TaskActionCapabilities, TaskTreeNode } from '../shared/types';
import { TaskCard, type TaskEditHandler } from './TaskCard';
import { columnActions } from './ColumnActions';
import type { ColumnTarget } from './ColumnManager';
import { bindTagColor } from './tagColors';

export interface TaskColumnItem {
  node: TaskTreeNode;
  forceExpandSubtasks?: boolean;
}

export interface TaskColumnProps {
  columnKey: string;
  title: string;
  createButton: HTMLButtonElement;
  items: TaskColumnItem[];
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
  taskService: TaskService;
  onEdit: TaskEditHandler;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
  target?: ColumnTarget;
  onColumnChange: (target: ColumnTarget, title: string | null) => void;
}

/**
 * Reusable task column component matching Google Tasks card columns.
 * Grows dynamically with task count up to the available height, then scrolls internally.
 * Preserves the order selected on the board, including explicitly requested completed tasks.
 */
export class TaskColumn {
  constructor(private readonly props: TaskColumnProps) {}

  render(): HTMLElement {
    const {
      columnKey,
      title,
      items,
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

    const heading = document.createElement('h2');
    heading.className = 'gtt-column-title';
    heading.textContent = title;
    if (tag) bindTagColor(heading, tag);
    titleWrap.appendChild(heading);

    const countBadge = document.createElement('span');
    countBadge.className = 'gtt-column-count';
    countBadge.textContent = String(items.length);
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
    const body = document.createElement('div');
    body.className = 'gtt-column-body';

    if (items.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'gtt-empty-state';
      emptyEl.textContent = emptyMessage;
      body.appendChild(emptyEl);
    } else {
      const list = document.createElement('div');
      list.className = 'gtt-task-list';
      for (const item of items) {
        const card = new TaskCard({
          columnKey,
          node: item.node,
          capabilities,
          highlightQuery,
          forceExpandSubtasks: Boolean(item.forceExpandSubtasks),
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
      body.appendChild(list);
    }

    section.appendChild(body);
    return section;
  }
}
