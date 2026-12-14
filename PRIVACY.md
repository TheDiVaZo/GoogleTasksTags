# Privacy Policy — TaskTags Extension

**Effective Date:** December 14, 2026

**TaskTags Extension** adds tag management, grouping, counters, search, filtering, and sorting to Google Tasks in Chrome (`https://tasks.google.com/` and the full-screen Google Tasks view inside Google Calendar).

## 1. Data Accessed

To provide its core functionality, the extension requests access to your Google Tasks data using Google OAuth 2.0 via `chrome.identity` with the following scope:

- `https://www.googleapis.com/auth/tasks` — to read your task lists, tasks, and subtasks, parse `:tags:...` metadata from task descriptions, and apply changes you initiate (adding or removing tags, moving tasks between lists, creating task lists, marking tasks complete/incomplete, updating due dates, adding subtasks, and deleting tasks).

The Tags section reads tag names from parent task descriptions across all lists, including completed and archived tasks. Renaming a tag updates matching `:tags:` entries in Google Tasks when you press Enter or leave the field. Merging tags and deleting a tag require confirmation. These actions preserve the tasks and leave subtask descriptions intact.

When the interface language is set to **Auto**, the extension inspects the host Google Tasks page language (`?hl=` parameter or `<html lang>`) and browser UI language (`chrome.i18n.getUILanguage()` / `navigator.languages`) locally in your browser solely to select the display language (defaulting to English).

## 2. Data Storage and Retention

- **Google Tasks data.** The extension reads task information from the Google Tasks page and the Google Tasks API. It processes task records in tab and background worker memory. It has no developer-operated server and does not save a copy of your task records or OAuth tokens in extension storage. Tag names and the filter values described below can contain information from your tasks.
- **Tasks by List.** The extension groups tasks by their list IDs and reads the order and visibility of lists from the Google Tasks sidebar. It processes this layout in memory. Choosing a different list from a task’s list badge moves the task through the Google Tasks API.
- **Tag names.** The extension automatically caches discovered tag names and the time of the last scan in `chrome.storage.local` so the settings panel can open quickly. These names come from your descriptions and may contain personal information. Names remain in the catalog even after the last task using them disappears, until you rename or delete the tag in settings or clear the extension’s local data.
- **Preferences and tag colors.** Chrome’s storage permission lets the extension save interface preferences (including which tabs are visible) and tag names with their chosen colors in `chrome.storage.sync`. Chrome may synchronize these values across devices using the same Chrome profile. If sync storage is unavailable, the extension uses `chrome.storage.local` and records pending changes locally. These preferences and the catalog belong to the Chrome profile and may be shared by Google Tasks accounts used in that profile.
- **Optional hidden-tag filter.** By default, which tags you hide is kept in memory. Enabling **Remember hidden tags** saves this selection in sync storage with the same local fallback. Turning it off clears the saved selection and retries a failed sync deletion on a later load. This setting does not control the separate catalog of tag names.
- **Search box.** Each view keeps its search text in page memory while you switch views. Reloading or closing the page clears that text. The extension evaluates searches locally and excludes the search box from saved settings.
- **Filters and sorting.** When you select **Apply**, the extension saves filters separately for All Tasks, Tasks by List, Tasks by Tags, and Task Filter. The last three views also save sorting rules. Google Tasks controls task order in All Tasks. The extension stores rules in `chrome.storage.sync`, with the same local fallback and Chrome profile sharing as other preferences. Rules include the filter logic, text you enter in conditions, selected tag names and list IDs, dates, numbers, sort fields, directions, order of priority, and the option to hide empty columns. These values may contain personal information. They remain until you change or reset them. Unapplied edits stay in memory. Filtering and sorting only change the display on your device and do not update tasks or their order in Google Tasks.

## 3. Data Sharing, Selling, and Tracking

- The extension does **not** collect analytics, telemetry, crash reports, or browsing history.
- The extension does **not** sell, rent, transfer, or share user data with any third parties.
- The extension does **not** display advertisements or use user data for advertising, profiling, or creditworthiness purposes.

## 4. Google API Services User Data Policy Compliance

TaskTags Extension's use and transfer to any other app of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the **Limited Use** requirements.

## 5. Revoking Access and Clearing Stored Data

You can manage these data separately.

1. To clear saved rules, choose **Reset** and then **Apply** in each view’s filter menu. Repeat this in each available sort menu. If Chrome cannot save to sync storage, the reset applies locally. An older synced value can remain on other devices until you successfully save there or to sync storage.
2. **Reset** in the extension settings popup restores general preferences and clears the saved hidden-tag selection. Your board rules, tag catalog, and colors remain available.
3. Under **Tags**, reset an individual color or select the trash icon to delete a tag. Confirming removes the tag from matching task descriptions and, after successful completion, from this device’s catalog and the saved colors.
4. Removing the extension in Chrome clears its local storage on this device. Changes already made to Google Tasks remain in your account.
5. Revoke access in your [Google Account Third-Party Access settings](https://myaccount.google.com/permissions).

## 6. Contact

If you have any questions about this Privacy Policy, please open an issue in the project repository:
https://github.com/TheDiVaZo/GoogleTasksTags/issues
