export type TaskStatus = 'needsAction' | 'completed';

export interface GoogleTaskList {
  id: string;
  title: string;
  updated?: string;
  etag?: string;
  /** Only a verified non-default list may show the delete action. */
  isDefault?: boolean;
}

/** Google Tasks represents deadlines as calendar dates without a time zone. */
export interface GoogleTaskDeadline {
  date?: { year: number; month: number; day: number };
}

export interface GoogleTaskRaw {
  id: string;
  etag?: string;
  title?: string;
  notes?: string;
  status: TaskStatus;
  due?: string;
  deadline?: GoogleTaskDeadline;
  completed?: string;
  parent?: string;
  position?: string;
  updated?: string;
  deleted?: boolean;
  hidden?: boolean;
  webViewLink?: string;
}

export interface TaskItem {
  id: string;
  etag?: string;
  listId: string;
  listTitle: string;
  title: string;
  /** Raw notes stored in Google Tasks. */
  notes: string;
  /** Visible description without attachment directives. Only parent tasks also strip tag directives. */
  displayNotes: string;
  /** Parsed deduplicated tags (only populated for parent tasks; empty for subtasks). */
  tags: string[];
  status: TaskStatus;
  due?: string;
  /** Independent completion deadline in YYYY-MM-DD format. */
  deadline?: string;
  completed?: string;
  parent?: string;
  position: string;
  updated?: string;
  /** Hydrated via native DOM bridge because Google Tasks API v1 does not expose `starred`. */
  starred: boolean;
  webViewLink?: string;
}

export interface TaskTreeNode {
  task: TaskItem;
  subtasks: TaskItem[];
  /** The parent and its subtasks are visible only because this board includes hidden tasks. */
  hiddenBySidebar?: boolean;
}

export type TaskEditTarget = 'task' | 'parent';

export interface TaskActionCapabilities {
  canToggleComplete: boolean;
  canSetDueDate: boolean;
  canSetDeadline: boolean;
  canOpenNativeDateTime: boolean;
  canToggleStar: boolean;
  canAddSubtask: boolean;
  canDelete: boolean;
  canEditTitle: boolean;
  canEditNotes: boolean;
  canEditTags: boolean;
}

export const V1_TASK_CAPABILITIES: Readonly<TaskActionCapabilities> = Object.freeze({
  canToggleComplete: true,
  canSetDueDate: true,
  canSetDeadline: true,
  canOpenNativeDateTime: true,
  canToggleStar: true,
  canAddSubtask: true,
  canDelete: true,
  canEditTitle: true,
  canEditNotes: true,
  canEditTags: true,
});

export type ExtensionTab = 'starred' | 'search' | 'lists' | 'tags' | null;

export interface TagColumnGroup {
  /** null denotes the optional column for tasks without tags. */
  tag: string | null;
  nodes: TaskTreeNode[];
  hiddenBySidebar?: boolean;
}

export interface SearchMatchResult {
  node: TaskTreeNode;
  matchedInSubtask: boolean;
}

export interface TaskSnapshot {
  lists: GoogleTaskList[];
  tasks: TaskItem[];
  lastSyncedAt: number;
}

export interface SidebarListVisibilityEntry {
  domListId: string;
  title: string;
  visible: boolean;
}

export interface TagFilterItem {
  tag: string;
  activeCount: number;
  visible: boolean;
}
