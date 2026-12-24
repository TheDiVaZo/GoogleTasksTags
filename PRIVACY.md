# Privacy Policy — TaskTags Extension

**Effective Date:** December 14, 2026

**TaskTags Extension** adds a task and subtask editor, tag management, grouping, counters, search, filtering, and sorting to Google Tasks in Chrome (`https://tasks.google.com/` and the full-screen Google Tasks view inside Google Calendar).

## 1. Data Accessed

The extension uses Google OAuth 2.0 through `chrome.identity` to request the `https://www.googleapis.com/auth/tasks` scope. This lets it read lists, tasks, and subtasks and apply changes you request. You can edit titles, descriptions, tags, completion status, and dates, move tasks between lists, rename lists, and create or delete lists, tasks, and subtasks.

On TaskTags boards, **Add task** opens a draft with editable defaults from the board, column, and your list preference. When you choose **Create**, TaskTags sends the new task to the Google Tasks API for the selected list. It then uses the returned task ID to create any subtasks. If a later operation fails, Google retains the items already created.

By default, TaskTags adds edit and quick delete buttons to task and subtask cards in Google’s All Tasks view. To match a card to Google Tasks API data, TaskTags reads task and list IDs from the page. It may ask you to sign in and refresh that data. You can hide these buttons separately under **Tabs → All Tasks**.

Quick delete hides a task and its subtasks immediately on your boards in the current tab. Select **Undo** within five seconds to cancel the deletion before TaskTags sends it to Google. The background worker holds the IDs, version identifier, timer, and cancellation token in memory. Closing the tab does not cancel a scheduled deletion. This delay applies only to the trash button on a card.

List column buttons use the Google Tasks API to rename or delete lists. Pressing Enter or leaving the name field saves a rename. In All Tasks, TaskTags reads list IDs, names, and permissions from the page. It looks up Google’s default list to protect it from deletion. While Google refreshes the page, TaskTags keeps confirmed changes in tab memory to display the new name or hide a deleted list in the board and sidebar.

Deleting a list requires confirmation and removes the entire list, including subtasks, completed and archived tasks, and tasks hidden by filters. Google also deletes assigned tasks from their originating Google Docs or Chat spaces. For its own confirmation dialog, TaskTags reads task IDs to count all affected tasks. It compares a temporary hash of the list ID, name, and task IDs before deletion and asks again if they changed. It keeps this information in memory only.

When you choose **Save** in the task editor, TaskTags uses the task’s version identifier (ETag) to check for conflicting changes when saving through the Google Tasks API. It may also read the current task and affected subtasks before saving. To change a star, the editor simulates one click on the task’s star button on the Google Tasks page when available. A save can involve several operations. If one fails, changes already applied remain in Google Tasks. Google controls when saved changes appear on its All Tasks cards.

Google Tasks stores descriptions, including Markdown, as plain text. TaskTags displays the Markdown source without rendering it or sending it to any third-party service. The editor shows parent task tags in a separate field and saves them in the description as `:tags:...`. In subtask descriptions, `:tags:...` remains ordinary text.

The Tags settings and tag column buttons act on parent tasks across all lists, regardless of the current board or filters, including completed and archived tasks. Renaming a tag updates matching `:tags:` entries in Google Tasks when you press Enter or leave the field. Merging tags and deleting a tag require confirmation. TaskTags can use a recent count for the preview. It checks the affected tasks again with Google before applying the change and asks for confirmation again if the set of tasks changed. These actions preserve the tasks and leave subtask descriptions intact.

To keep the sidebar in sync with Google Tasks, the extension reads the navigation controls and their selected state from the page’s Document Object Model (DOM). It hides Google’s original All Tasks and Starred buttons and displays its own tab controls. It can still activate the hidden buttons to open a Google view. For example, the extension can open All Tasks in the background to handle stars or show it when you choose to set a time in Google Tasks. Hiding a tab changes its visibility in the sidebar and leaves your tasks intact.

By default, the Starred tab opens the TaskTags board. Turn off **Replace the original board** under **Tabs → Starred** to use Google’s Starred view. The extension reads star status from the All Tasks page DOM and uses Google’s controls there when you add or remove a star. A task you create with a star can appear on the TaskTags Starred board while Google is still loading its card. The same list and tag visibility settings apply as on other TaskTags boards. This feature requires no additional OAuth permissions.

When the interface language is set to **Auto**, the extension inspects the host Google Tasks page language (`?hl=` parameter or `<html lang>`) and browser UI language (`chrome.i18n.getUILanguage()` / `navigator.languages`) locally in your browser solely to select the display language (defaulting to English).

## 2. Data Storage and Retention

- **Google Tasks data.** The extension reads task information from the Google Tasks page and the Google Tasks API. It processes task records in tab and background worker memory. It has no developer-operated server and does not save a copy of your task records or OAuth tokens in extension storage. Tag names and the filter values described below can contain information from your tasks.
- **Tag index.** The background worker temporarily associates tag names with list and task IDs in memory to count matching tasks. The index contains no descriptions and is cleared when the worker stops.
- **Pending changes and open tabs.** TaskTags shows card edits immediately and briefly groups rapid tag changes to the same task before sending them to Google. Pending edits stay in tab memory and may be lost if the tab closes before sending. To keep boards in sync, the extension shares confirmed updates, including list names and IDs, task IDs, descriptions, and version identifiers, with its own components in other open Google Tasks views in this browser.
- **Editor drafts.** Unsaved edits stay in tab memory only. Subtask changes made inside a task editor share the parent task’s draft, including additions, deletions and changes to subtask order. When you select **Create** or **Save**, the extension sends the chosen order to Google Tasks. Discarding the draft, reloading the page, or closing the tab clears unsaved changes.
- **Default list.** When you open settings, TaskTags requests your list names and IDs from Google Tasks to populate the list selector. It stores only the selected list ID for this preference in `chrome.storage.sync`, with the same local fallback as other preferences. Choose **Automatic** to clear the selection. If the selected list is unavailable, TaskTags uses the first visible list or, if all are hidden, the first available list. A list column takes precedence.
- **Stars on new tasks.** When you create a starred task, TaskTags keeps its identifiers in tab memory until the matching Google star button becomes available. It then removes the request and clicks the button once if needed. Removing the pending star, deleting the task through TaskTags, leaving the Tasks page, reloading, or closing the tab clears the request. If Google never loads the button during that session, the task may remain unstarred in Google.
- **Tasks by List.** The extension groups tasks by their list IDs and reads the order and visibility of lists from the Google Tasks sidebar. It processes this layout in memory. Choosing a different list from a task’s list badge moves the task through the Google Tasks API.
- **Tag names.** The extension automatically caches discovered tag names and the time of the last scan in `chrome.storage.local` so the settings panel can open quickly. These names come from your descriptions and may contain personal information. Names remain in the catalog even after the last task using them disappears, until you rename or delete the tag in settings or on a board, or clear the extension’s local data.
- **Custom tag order.** When you move a tag, the extension saves an ordered list of known tag names in `chrome.storage.sync`, including hidden tags and tags without a chosen color. It adds newly discovered names to the end of the list. If sync storage is unavailable, the extension saves the order locally and retries syncing later. Selecting **Sort alphabetically** clears the saved order and keeps the local catalog.
- **Preferences and tag colors.** The extension saves sidebar tab order, visibility, the startup preference, display settings, and tag names with their chosen colors in `chrome.storage.sync`. Display settings include whether to show the editor button in All Tasks, quick delete buttons and column actions on individual tabs, whether to replace Google’s Starred board, how to group starred tasks, and whether to show tags on task cards in both versions of Starred. Chrome may synchronize these values across devices using the same Chrome profile. If sync storage is unavailable, the extension uses `chrome.storage.local` and records pending changes locally. These preferences and the catalog belong to the Chrome profile and may be shared by Google Tasks accounts used in that profile.
- **Last opened tab.** The default startup setting is **Follow Google Tasks**. The extension saves a single sidebar tab identifier in `chrome.storage.local` on this device only when you choose **Last opened tab**. Each selection replaces the previous identifier. The extension does not sync this identifier or keep a history of tab selections. Changing the startup option or resetting preferences clears the identifier. If you switch to another startup option on a different device while the extension is inactive here, the extension clears the identifier the next time it loads the updated settings.
- **Optional hidden-tag filter.** By default, which tags you hide is kept in memory. Enabling **Remember hidden tags** saves this selection in sync storage with the same local fallback. Turning it off clears the saved selection and retries a failed sync deletion on a later load. This setting does not control the separate catalog of tag names.
- **Search box.** Each view keeps its search text in page memory while you switch views. Reloading or closing the page clears that text. The extension evaluates searches locally and excludes the search box from saved settings.
- **Filters and sorting.** When you select **Apply**, the extension saves filters separately for All Tasks, the TaskTags Starred board, Tasks by List, Tasks by Tags, and Task Filter. Each TaskTags board also saves its sorting rules and the **Group tasks** preference. Google controls task order in its own All Tasks and Starred views. The extension stores rules in `chrome.storage.sync`, with the same local fallback and Chrome profile sharing as other preferences. Rules include the filter logic, text you enter in conditions, selected tag names and list IDs, dates, numbers, sort fields, directions, order of priority, and the option to hide empty columns. These values may contain personal information. They remain until you change or reset them. Unapplied edits stay in memory.
- **Groups within columns.** TaskTags uses the selected sort fields, including tags, to group tasks locally. Group headings can show task titles, list names, tags, dates, star status, and counts. The extension keeps group values and your choice of which groups to collapse in tab memory until you reload or close the page. Filtering, sorting, and grouping change only the display. They do not change your tasks or their order in Google Tasks.
- **Starred board rules.** The TaskTags Starred board shows one column by default. You can group tasks by list or by tag, with an **Untagged** column for tasks without tags. Changing the grouping only changes the layout. All three layouts share a single set of user filters and sorting rules stored under `gtt_board_starred_v1`, independent of other boards. A task must match the board’s built-in conditions, the search text, and your filters together. Built-in conditions, such as requiring a star, stay out of the filter editor and are never saved with your rules.

## 3. Data Sharing, Selling, and Tracking

- The extension does **not** collect analytics, telemetry, crash reports, or browsing history.
- The extension does **not** sell, rent, transfer, or share user data with any third parties.
- The extension does **not** display advertisements or use user data for advertising, profiling, or creditworthiness purposes.

## 4. Google API Services User Data Policy Compliance

TaskTags Extension's use and transfer to any other app of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the **Limited Use** requirements.

## 5. Revoking Access and Clearing Stored Data

You can manage these data separately.

1. To clear saved rules, choose **Reset** and then **Apply** in each view’s filter menu. Repeat this in each available sort menu. On the TaskTags Starred board, each reset applies to all three layouts. If Chrome cannot save to sync storage, the reset applies locally. An older synced value can remain on other devices until you successfully save there or to sync storage.
2. **Restore order** under **Tabs** resets only the sidebar tab order. **Reset** in the extension settings popup restores all interface preferences, including tab visibility and startup behavior, and clears both the last tab identifier and the saved hidden-tag selection. Your board rules, tag catalog, and colors remain available.
3. Under **Tags**, reset an individual color or select the trash icon to delete a tag. Confirming removes the tag from matching task descriptions and, after successful completion, from this device’s catalog and the saved colors.
4. Removing the extension in Chrome clears its local storage on this device. Changes already made to Google Tasks remain in your account.
5. Revoke access in your [Google Account Third-Party Access settings](https://myaccount.google.com/permissions).

## 6. Contact

If you have any questions about this Privacy Policy, please open an issue in the project repository:
https://github.com/TheDiVaZo/GoogleTasksTags/issues
