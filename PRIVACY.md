# Privacy Policy — TaskTags Extension

**Effective Date:** December 14, 2026

**TaskTags Extension** is a Chrome browser extension that adds tag management, tag-based grouping, task counters, and full-text search directly into the Google Tasks web interface (`https://tasks.google.com/` and the full-screen Google Tasks view inside Google Calendar).

## 1. Data Accessed

To provide its core functionality, the extension requests access to your Google Tasks data using Google OAuth 2.0 via `chrome.identity` with the following scope:

- `https://www.googleapis.com/auth/tasks` — to read your task lists, tasks, and subtasks, parse `:tags:...` metadata from task descriptions, and apply changes you initiate (adding or removing tags, moving tasks between lists, creating task lists, marking tasks complete/incomplete, updating due dates, adding subtasks, and deleting tasks).

The Tags section reads tag names from parent task descriptions across all lists, including completed and archived tasks. Renaming a tag updates matching `:tags:` entries in Google Tasks when you press Enter or leave the field. Merging tags and deleting a tag require confirmation. These actions preserve the tasks and leave subtask descriptions intact.

When the interface language is set to **Auto**, the extension inspects the host Google Tasks page language (`?hl=` parameter or `<html lang>`) and browser UI language (`chrome.i18n.getUILanguage()` / `navigator.languages`) locally in your browser solely to select the display language (defaulting to English).

## 2. Data Storage and Retention

- **Google Tasks data.** The extension reads and updates tasks directly through the Google Tasks API. It has no developer-operated server. The extension processes task records and links between tasks and tags in tab and background worker memory. It does not persist task IDs, titles, full descriptions, due dates, lists, subtasks or OAuth tokens.
- **Tag names.** The extension automatically caches discovered tag names and the time of the last scan in `chrome.storage.local` so the settings panel can open quickly. These names come from your descriptions and may contain personal information. Names remain in the catalog even after the last task using them disappears, until you rename or delete the tag in settings or clear the extension’s local data.
- **Preferences and tag colors.** Chrome’s storage permission lets the extension save interface preferences and tag names with their chosen colors in `chrome.storage.sync`. Chrome may synchronize these values across devices using the same Chrome profile. If sync storage is unavailable, the extension uses `chrome.storage.local` and records pending changes locally. These preferences and the catalog belong to the Chrome profile and may be shared by Google Tasks accounts used in that profile.
- **Optional hidden-tag filter.** By default, which tags you hide is kept in memory. Enabling **Remember hidden tags** saves this selection in sync storage with the same local fallback. Turning it off clears the saved selection and retries a failed sync deletion on a later load. This setting does not control the separate catalog of tag names.

## 3. Data Sharing, Selling, and Tracking

- The extension does **not** collect analytics, telemetry, crash reports, or browsing history.
- The extension does **not** sell, rent, transfer, or share user data with any third parties.
- The extension does **not** display advertisements or use user data for advertising, profiling, or creditworthiness purposes.

## 4. Google API Services User Data Policy Compliance

TaskTags Extension's use and transfer to any other app of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the **Limited Use** requirements.

## 5. Revoking Access and Clearing Stored Data

You can manage these data separately.

1. **Reset** in the popup restores interface preferences and clears the saved visibility filter. Your tag catalog and colors remain available.
2. Under **Tags**, reset an individual color or select the trash icon to delete a tag. Confirming removes the tag from matching task descriptions and, after successful completion, from this device’s catalog and the saved colors.
3. Removing the extension in Chrome clears its local storage on this device. Changes already made to Google Tasks remain in your account.
4. Revoke access in your [Google Account Third-Party Access settings](https://myaccount.google.com/permissions).

## 6. Contact

If you have any questions about this Privacy Policy, please open an issue in the project repository:
https://github.com/TheDiVaZo/GoogleTasksTags/issues
