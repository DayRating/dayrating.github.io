# Day Rating
A small, installable web journal written in plain HTML, CSS, and JavaScript.

You can use Day Rating as a guest or sign in with Google. For a local demo, automated checks, or live Firebase setup, see [Backend setup](BACKEND.md).

## Sync and transfer

Tap the status at the top of the app or choose **Settings → How syncing works**.

- **On this device** means the guest journal lives in this browser or installed app. Signing in switches journals. Use **Manage guest entries** to review dates and copy entries into your account. Different versions of the same date default to the account version.
- **Synced** means the account journal has been confirmed by the server. Guest copies remain independent. Removing matching copies is optional and only affects the guest journal.
- **Waiting to sync** means you should keep the app open or reopen it online. On a trusted device, you can edit offline after the first sync. On a shared device, stay connected to save. If multiple devices change a date, the last write received by the server wins.
- **Sync failed** means you should check the status details and review the affected entry before trying again. Keep your local data until you confirm the account has the expected entries.

Sync also propagates deletions. Keep a separate CSV export if you need an independent backup.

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
- accounts.js, cloud.js and transfer.js: Google sign-in, sync status, Firestore storage and guest transfer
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
