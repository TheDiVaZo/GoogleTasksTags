# Privacy Policy — TaskTags Extension

**Effective Date:** December 13, 2026

**TaskTags Extension** is a Chrome browser extension that adds tag management, tag-based grouping, task counters, and full-text search directly into the Google Tasks web interface (`https://tasks.google.com/` and the full-screen Google Tasks view inside Google Calendar).

## 1. Data Accessed

To provide its core functionality, the extension requests access to your Google Tasks data using Google OAuth 2.0 via `chrome.identity` with the following scope:

- `https://www.googleapis.com/auth/tasks` — to read your task lists, tasks, and subtasks, parse `:tags:...` metadata from task descriptions, and apply changes you initiate (adding or removing tags, moving tasks between lists, creating task lists, marking tasks complete/incomplete, updating due dates, adding subtasks, and deleting tasks).

In addition, when the interface language is set to **Auto**, the extension inspects the host Google Tasks page language (`?hl=` parameter or `<html lang>`) and browser UI language (`chrome.i18n.getUILanguage()` / `navigator.languages`) locally in your browser solely to select the display language (defaulting to English).

## 2. Data Storage and Retention

- **No external servers:** The extension communicates exclusively with the official Google Tasks REST API (`https://tasks.googleapis.com/`). It does not operate any backend server and never sends your tasks, OAuth tokens, preferences, or personal information to the developer or any third party.
- **No persistent storage of task content or tokens:** The extension does **not** store your tasks, titles, descriptions, due dates, subtasks, task lists, or OAuth tokens in `localStorage`, `sessionStorage`, `IndexedDB`, `chrome.storage`, or cookies. Task data is held strictly in transient browser tab memory while the Google Tasks page is open and is cleared when the tab is closed or refreshed.
- **Extension settings in `chrome.storage`:** Using Chrome's `storage` permission, the extension saves your UI preferences (such as interface language, visibility toggles for tabs/toolbars/counters, list badge display options, and tag column sorting) in `chrome.storage.sync` (falling back to `chrome.storage.local` if sync is unavailable) so settings persist and sync across browsers signed in to your Chrome profile.
- **Optional hidden-tag filter state:** By default, sidebar tag visibility filters are kept only in memory. If you explicitly enable **"Remember hidden tags"** in the extension settings, the names of tags you hide in the sidebar are stored in `chrome.storage.sync` (or `chrome.storage.local` fallback) to preserve your filter across page reloads. Disabling this option immediately deletes the saved hidden-tag list from Chrome storage.

## 3. Data Sharing, Selling, and Tracking

- The extension does **not** collect analytics, telemetry, crash reports, or browsing history.
- The extension does **not** sell, rent, transfer, or share user data with any third parties.
- The extension does **not** display advertisements or use user data for advertising, profiling, or creditworthiness purposes.

## 4. Google API Services User Data Policy Compliance

TaskTags Extension's use and transfer to any other app of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the **Limited Use** requirements.

## 5. Revoking Access and Clearing Stored Data

You can revoke the extension's access to your Google Tasks and delete stored settings at any time by:

1. Clicking **Reset** in the extension popup (or disabling **"Remember hidden tags"** to immediately erase saved hidden-tag names),
2. Removing the extension from Chrome (`chrome://extensions/`), which automatically deletes all `chrome.storage` data associated with the extension, and/or
3. Revoking access in your [Google Account Third-Party Access settings](https://myaccount.google.com/permissions).

## 6. Contact

If you have any questions about this Privacy Policy, please open an issue in the project repository:
https://github.com/TheDiVaZo/GoogleTasksTags/issues
