# Optional Day Rating accounts

The feature branch is a preview. Keep GitHub Pages pointed at main. Switching Git branches changes the files served by any Python server in the same folder. Use port 8001 and synthetic data for development. Guest data belongs to a browser origin, so a branch alone cannot isolate it. Never put a journal CSV, password, private key or admin credentials in this repository.

## Test without a Firebase project

Use Python 3, a [Firebase CLI](https://firebase.google.com/docs/cli) installation and Java 21. Run these commands from the repository root in two terminals.

```sh
firebase emulators:start --only auth,firestore --project demo-day-rating
```

```sh
python tests/preview.py
```

Open [the local demo](http://127.0.0.1:8001/). The preview server substitutes demo configuration in memory. Select **Continue with Google** and use a simulated Google account. Use another browser profile for a second device. This demo stores emulated cloud data only until you stop the emulators. Clear site data for this test origin between sessions. Stop servers with Ctrl+C.

To run automatic checks, leave the emulators running and use `python tests/preview.py --test`. Open the temporary address it prints in an empty browser profile. The test registers and deletes a synthetic user, verifies access rules, checks merge consent and conflict recovery, edits from a second client, disables Firestore networking, reloads to replay a queued edit, restores a deletion, signs out and signs back in with Google. Expect **PASS** at the top after several page reloads. The local preview disables the app service worker. Offline page launches require a separate installed-app test.

## Connect your own Firebase project

1. In the [Firebase console](https://console.firebase.google.com/), create a project on Spark. Leave billing disabled. Analytics is optional and unused.
2. In **Build → Authentication → Sign-in method**, enable **Google**, select a project support email and save. Export any needed journals from password-only accounts before disabling **Email/Password**. Leave passwordless sign-in disabled. In Authentication settings, check authorized domains. Add your HTTPS preview hostname and `jack-kruger.github.io` for the eventual release. Add `localhost` only if testing the live project locally. Open the preview in a normal browser with pop-ups allowed. Choose **Continue with Google** and select the same Google account on both devices. Different Firebase user IDs have separate journals.
3. In **Build → Firestore Database**, create the default Standard database in production mode and select a region close to your users. In **Rules**, replace the contents with [firestore.rules](firestore.rules) and click **Publish**. Alternatively, after `firebase login`, use `firebase deploy --only firestore:rules --project YOUR_PROJECT_ID`. Repeat this step for rule changes. GitHub Pages does not deploy database rules.
4. In project settings, register a Web app using **</>**. Skip Firebase Hosting. Copy the web configuration object into [firebase-config.js](firebase-config.js), replacing `null`. Keep the assignment to `window.dayRatingConfig`. The public client configuration identifies your project. Database access is enforced by the published rules.
5. From the repository root, use `python -m http.server 8001 --bind 127.0.0.1` and visit [localhost](http://localhost:8001/). Use a fresh browser profile and test addresses you control. Confirm the Google account picker and sync work. The demo preview command always uses emulators, even after configuration.
6. Run `python release.py` after changing any shipped asset, including the configuration. Commit the complete release metadata with the changes. For phone testing, publish only the static files listed in `version.json`, plus `version.json` and `sw.js`, to a separate HTTPS preview origin. Do not change production Pages settings. Check offline startup, sign-out and synchronization on a phone and a computer. After review, prepare `python release.py 2.0.0` before merging into main.

## Behavior and limits

- Deploy the new rules before publishing version 2.2.0. The app listens to both users/{uid}/entries and users/{uid}/deletedEntries. No migration is required. Refresh older installed clients before account erasure so they also clear archived versions.
- Merging requires consent and a live connection. Transactions process 25 dates at a time. Guest conflicts use stable document IDs for retries. Each group is verified against the server before unchanged guest rows are removed locally. See README for conflict behavior.
- Use one account tab per browser profile and origin. Only check **Trusted device** on a private device. That keeps credentials and Firestore data locally. Other sessions use memory and require connectivity to save. Before closing a shared browser, sign out. On a trusted device, reconnect and wait for pending edits first. Clearing site data can destroy unsynchronized edits.
- The most recent write received for a date wins, including a delete or restore. Recently Deleted retains entries for up to 30 days. Expired rows are cleaned up when the journal next opens with a connection. A date change moves the entry. It does not create a second recoverable copy.
- Account deletion requires Google reauthentication. The app blocks new cloud writes with a deletion marker, removes the journal, clears local account storage and deletes the login. A marker containing only the deletion flag remains at the old user ID. If interrupted, sign in and retry deletion. Guest entries remain separate.
- The [Spark quotas](https://firebase.google.com/docs/firestore/quotas) are shared by everyone. The active journal listener reads the user's collection, so frequent reconnects and large journals increase reads. Quota exhaustion can interrupt saves and sync. Monitor Usage in the Firebase console. There are no managed backups on this setup. CSV export is available for an independent copy.
- The app ships the official Firebase Web SDK 12.7.0 compatibility builds from Google's gstatic.com for app, auth and firestore. Update all three together and refresh the release hashes. See the [Firebase JS SDK license](https://github.com/firebase/firebase-js-sdk/blob/main/LICENSE).
