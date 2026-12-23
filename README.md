# Day Rating
A small, installable web journal written in plain HTML, CSS, and JavaScript.

This branch adds optional accounts. For a local demo, automated checks, or live Firebase setup, see [Backend setup](BACKEND.md). Without a Firebase project the app opens in guest mode.

## Run in Codespaces
Place the contents of this folder in your repository root. From that directory:
```bash
python3 -m http.server 8000
```
Open forwarded port 8000 in your browser. Save your edits and refresh the app.

## Files
- index.html: visible page structure and app navigation
- style.css: responsive appearance, dark mode and layout
- app.js: IndexedDB storage, ratings, history, chart, editor and CSV
- manifest.json: home-screen app metadata
- sw.js: caches the app's files for offline use
- icon-180.png, icon-192.png, icon-512.png: home-screen icons

## Data
Guest entries are stored in IndexedDB at the website's origin (web address). Verified accounts sync to a private Firestore collection. Transferring guest entries requires consent.
The one-entry-per-date rule uses local calendar dates.
CSV import accepts Date,Rating and optional Notes columns; export includes all three.
The date format is YYYY-MM-DD, and ratings are whole numbers from 0 to 100.
Import validates the entire file and asks before merging by date. With a Notes column, imported notes replace existing notes; without it, existing notes are retained.
CSV import rejects duplicate dates within the file and future dates.
Keep backups, especially before moving from a temporary Codespaces URL to a permanent URL.
The chart uses rolling 7-, 30-, 90-, and 365-day windows or a custom range.

## Install eventually
Deploy the static files to a permanent HTTPS host. Open the deployed URL in Safari, use Share > Add to Home Screen.
The service worker caches app files after a successful first online visit; the journal data is independent of the cached files.
Before publishing changes, run `python release.py` to refresh version numbers and hashes together.
