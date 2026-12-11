# Privacy Policy — Google Tasks — Task Tags

**Effective Date:** December 12, 2026

**Google Tasks — Task Tags** is a Chrome browser extension that adds tag-based grouping and full-text search directly into the Google Tasks web interface (`https://tasks.google.com/` and the full-screen Google Tasks view inside Google Calendar).

## 1. Data Accessed

To provide its core functionality, the extension requests access to your Google Tasks data using Google OAuth 2.0 via `chrome.identity` with the following scope:

- `https://www.googleapis.com/auth/tasks` — to read your task lists, tasks, and subtasks, parse `:tags:...` metadata from task descriptions, and apply changes you initiate (marking tasks complete/incomplete, updating due dates, adding subtasks, and deleting tasks).

## 2. Data Storage and Retention

- **No external servers:** The extension communicates exclusively with the official Google Tasks REST API (`https://tasks.googleapis.com/`). It does not operate any backend server and never sends your tasks, OAuth tokens, or personal information to the developer or any third party.
- **No persistent local storage:** The extension does not store your tasks, descriptions, tags, or OAuth tokens in `localStorage`, `sessionStorage`, `IndexedDB`, `chrome.storage`, or cookies. Task data is held strictly in transient browser tab memory while the Google Tasks page is open and is cleared when the tab is closed or refreshed.

## 3. Data Sharing, Selling, and Tracking

- The extension does **not** collect analytics, telemetry, crash reports, or browsing history.
- The extension does **not** sell, rent, transfer, or share user data with any third parties.
- The extension does **not** display advertisements or use user data for advertising, profiling, or creditworthiness purposes.

## 4. Google API Services User Data Policy Compliance

Google Tasks — Task Tags' use and transfer to any other app of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the **Limited Use** requirements.

## 5. Revoking Access

You can revoke the extension's access to your Google Tasks at any time by:

1. Removing the extension from Chrome (`chrome://extensions/`), and/or
2. Revoking access in your [Google Account Third-Party Access settings](https://myaccount.google.com/permissions).

## 6. Contact

If you have any questions about this Privacy Policy, please open an issue in the project repository:
https://github.com/TheDiVaZo/GoogleTasksTags/issues
