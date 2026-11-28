# TVCC Quiz Assistant v3.2 (experimental)

## Fixed in this release
After selecting an answer and clicking Next, the extension saves a `navigating` state **before** the page changes. The new TVCC page (or Chrome tab update) wakes the background worker, verifies that a different question loaded, and automatically begins the next ChatGPT request. It stops when Next is unavailable, or if the question does not change.

## Installation
1. Remove the older version from `chrome://extensions`.
2. Unzip this package and use Load unpacked on the `tvcc-study-helper` folder.
3. Refresh TVCC and ChatGPT tabs; start on an open question.
4. Stop via the helper panel. Final quiz submission is always manual.

This is an experimental adaptation and has not been tested against your logged-in TVCC session. Check your course's AI-assistance rules.

## Version 3.3 interface change
- `Open ChatGPT` appears in the TVCC floating panel only when no `chatgpt.com` tab is open. Click it to open a new ChatGPT tab.
- Clearly labeled **Start** and **Stop** buttons retain the exact existing `START_AUTO` and `STOP_AUTO` behavior.
- All question-reading, JSON-handling, answer-selection and navigation logic is copied unchanged from version 3.2.
