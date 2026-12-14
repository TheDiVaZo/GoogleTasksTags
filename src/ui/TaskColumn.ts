import type { TaskService } from '../data/TaskService';
import { t } from '../i18n/i18n';
import type { GoogleTaskList, TaskActionCapabilities, TaskTreeNode } from '../shared/types';
import { Icons } from './icons';
import { TaskCard } from './TaskCard';
import { bindTagColor } from './tagColors';

export interface TaskColumnItem {
  node: TaskTreeNode;
  forceExpandSubtasks?: boolean;
}

export interface TaskColumnProps {
  columnKey: string;
  title: string;
  items: TaskColumnItem[];
  capabilities: TaskActionCapabilities;
  highlightQuery?: string;
  showListBadge?: boolean;
  showListBadgeIcon?: boolean;
  availableTags: string[];
  availableLists: GoogleTaskList[];
  emptyMessage: string;
  variant: 'single' | 'board';
  completedExpandedState: Map<string, boolean>;
  taskService: TaskService;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
  headerExtra?: HTMLElement;
}

/**
 * Reusable task column component matching Google Tasks card columns.
 * Grows dynamically with task count up to the available height, then scrolls internally.
 * Splits tasks into active tasks on top + collapsible "Выполненные" section at the bottom.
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
      variant,
      completedExpandedState,
      taskService,
      onNotify,
      headerExtra,
    } = this.props;

    const section = document.createElement('section');
    section.className =
      variant === 'single' ? 'gtt-column gtt-column-single' : 'gtt-column gtt-column-board';

    // Header
    const header = document.createElement('header');
    header.className = 'gtt-column-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'gtt-column-title-wrap';

    const heading = document.createElement('h2');
    heading.className = 'gtt-column-title';
    heading.textContent = title;
    if (variant === 'board') bindTagColor(heading, title);
    titleWrap.appendChild(heading);

    const countBadge = document.createElement('span');
    countBadge.className = 'gtt-column-count';
    countBadge.textContent = String(items.length);
    titleWrap.appendChild(countBadge);

    header.appendChild(titleWrap);
    if (headerExtra) {
      header.appendChild(headerExtra);
    }
    section.appendChild(header);

    // Scrollable body
    const body = document.createElement('div');
    body.className = 'gtt-column-body';

    const activeItems = items.filter((item) => item.node.task.status !== 'completed');
    const completedItems = items.filter((item) => item.node.task.status === 'completed');

    if (items.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'gtt-empty-state';
      emptyEl.textContent = emptyMessage;
      body.appendChild(emptyEl);
    } else {
      if (activeItems.length > 0) {
        const activeList = document.createElement('div');
        activeList.className = 'gtt-task-list';
        for (const item of activeItems) {
          const card = new TaskCard({
            columnKey,
            node: item.node,
            capabilities,
            highlightQuery,
            forceExpandSubtasks: Boolean(item.forceExpandSubtasks),
            showListBadge,
            showListBadgeIcon,
            availableTags,
            availableLists,
            taskService,
            onNotify,
          });
          activeList.appendChild(card.render());
        }
        body.appendChild(activeList);
      } else {
        const allDoneNote = document.createElement('div');
        allDoneNote.className = 'gtt-all-done-note';
        allDoneNote.textContent = t('column.all_done');
        body.appendChild(allDoneNote);
      }

      if (completedItems.length > 0) {
        // Automatically expand completed section if user is actively searching and matches exist there
        const hasSearchQuery = highlightQuery.trim().length > 0;
        const storedExpanded = completedExpandedState.get(columnKey);
        const isExpanded = storedExpanded ?? hasSearchQuery;

        const completedSection = document.createElement('div');
        completedSection.className = 'gtt-completed-section';

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'gtt-completed-toggle';
        toggleBtn.setAttribute('aria-expanded', String(isExpanded));

        const chevronSlot = document.createElement('span');
        chevronSlot.className = 'gtt-completed-chevron';
        chevronSlot.appendChild(isExpanded ? Icons.chevronDown(18) : Icons.chevronRight(18));

        const toggleLabel = document.createElement('span');
        toggleLabel.textContent = t('column.completed_toggle', { count: completedItems.length });

        toggleBtn.appendChild(chevronSlot);
        toggleBtn.appendChild(toggleLabel);

        const completedList = document.createElement('div');
        completedList.className = 'gtt-task-list gtt-completed-list';
        completedList.hidden = !isExpanded;

        for (const item of completedItems) {
          const card = new TaskCard({
            columnKey,
            node: item.node,
            capabilities,
            highlightQuery,
            forceExpandSubtasks: Boolean(item.forceExpandSubtasks),
            showListBadge,
            showListBadgeIcon,
            availableTags,
            availableLists,
            taskService,
            onNotify,
          });
          completedList.appendChild(card.render());
        }

        toggleBtn.addEventListener('click', () => {
          const nextExpanded = Boolean(completedList.hidden);
          completedList.hidden = !nextExpanded;
          completedExpandedState.set(columnKey, nextExpanded);
          toggleBtn.setAttribute('aria-expanded', String(nextExpanded));
          chevronSlot.replaceChildren(
            nextExpanded ? Icons.chevronDown(18) : Icons.chevronRight(18),
          );
        });

        completedSection.appendChild(toggleBtn);
        completedSection.appendChild(completedList);
        body.appendChild(completedSection);
      }
    }

    section.appendChild(body);
    return section;
  }
}
