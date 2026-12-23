"use strict";

// The guest database is never opened by Firebase. Only an explicit transfer copies rows.
let auth, cloud, trusted = false;
const inviteKey = "day-rating-invite-dismissed";
function setReady(ready) {
  for (const id of ["today-save", "add-entry", "import-csv", "export-csv"]) $(id).disabled = !ready;
}
function notice(text = "", error = false) {
  $("sync-notice").hidden = !text;
  feedback("sync-notice", text, error);
}
function accountError(error) {
  const message = {
    "auth/network-request-failed": "Connect to the internet and try again.",
    "auth/too-many-requests": "Too many attempts. Please try again later.",
    "auth/popup-blocked": "Allow pop-ups for this site and try again in your browser.",
    "auth/popup-closed-by-user": "Google sign-in canceled. Try again when ready.",
    "auth/unauthorized-domain": "Add this hostname in Firebase Authentication → Settings → Authorized domains.",
    "auth/operation-not-allowed": "Enable this sign-in provider in Firebase Authentication.",
    "auth/account-exists-with-different-credential": "This address is already connected to another sign-in method. Choose a different Google account.",
    "auth/user-mismatch": "Choose the Google account shown in Settings.",
    "permission-denied": "Access denied. Check your email verification and database rules.",
    "resource-exhausted": "Sync quota reached. Retry when the quota resets."
  }[error.code];
  return message || error.message;
}
function bindAction(id, action) {
  $(id).onclick = async () => {
    if (busy) return;
    busy = true;
    $(id).disabled = true;
    feedback("account-message");
    try { await action(); }
    catch (error) { feedback("account-message", accountError(error), true); }
    finally { busy = false; $(id).disabled = false; }
  };
}
let busy = false;
function googleProvider() {
  const provider = new firebase.auth.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return provider;
}
function usesGoogle(user) {
  return user.providerData.some(provider => provider.providerId === "google.com");
}
// Complete storage changes before the final tap so Safari can open the popup
// while the browser still considers the action user-initiated.
let preparation = 0;
async function prepareSignIn() {
  const attempt = ++preparation;
  const remember = $("trust").checked;
  $("trust-info").textContent = remember
    ? "Stay signed in and keep an offline copy here. Edits sync when you reopen the app online. Only trust a private device."
    : "Online only. You’ll need a connection to save and must sign in again after closing the app.";
  $("submit-auth").disabled = true;
  feedback("auth-message", "Preparing sign-in…");
  try {
    await auth.setPersistence(remember ? "local" : "none");
    if (attempt !== preparation) return;
    trusted = remember;
    $("submit-auth").disabled = false;
    feedback("auth-message");
  } catch (error) {
    if (attempt === preparation) feedback("auth-message", accountError(error), true);
  }
}
function openAuth(mode) {
  const form = $("account-form");
  form.dataset.mode = mode;
  const erase = mode === "erase";
  $("account-title").textContent = erase ? "Delete account" : "Continue with Google";
  $("account-help").textContent = erase
    ? "Confirm with Google to permanently delete the cloud journal for " + auth.currentUser.email + ". Guest entries will remain."
    : "Choose your Google account to sign in or create a journal. Only trust a private device.";
  $("trust-label").hidden = erase;
  $("submit-auth").textContent = $("account-title").textContent;
  $("submit-auth").disabled = false;
  feedback("auth-message");
  if (!$("account-dialog").open) $("account-dialog").showModal();
  if (!erase) prepareSignIn();
}
function bindAccounts() {
  const dialog = $("account-dialog");
  document.querySelectorAll("[data-account]").forEach(button => {
    button.onclick = () => { if (!busy) openAuth(button.dataset.account); };
  });
  $("dismiss").onclick = () => {
    $("invitation").hidden = true;
    localStorage.setItem(inviteKey, "yes");
  };
  $("trust").onchange = prepareSignIn;
  function cancelSignIn() {
    if ($("cancel-auth").disabled) return;
    if (!busy) {
      preparation++;
      dialog.close();
    } else if (confirm("Stop waiting for Google and reload Day Rating? Unsaved edits will be lost.")) {
      // Firebase has no public cancel method. End the pending popup operation
      // before another session can start or a late response can switch journals.
      location.reload();
    }
  }
  $("cancel-auth").onclick = cancelSignIn;
  dialog.oncancel = event => { event.preventDefault(); cancelSignIn(); };
  $("restart-signin").onclick = cancelSignIn;
  $("account-form").onsubmit = async event => {
    event.preventDefault();
    if (busy || $("submit-auth").disabled) return;
    const mode = event.target.dataset.mode;
    busy = true;
    $("submit-auth").disabled = $("trust").disabled = true;
    $("cancel-auth").disabled = mode === "erase";
    let helpTimer;
    feedback("auth-message");
    try {
      if (mode === "erase") {
        if (confirm("Permanently delete this account and all its cloud entries? This cannot be undone.")) await logout(true);
      } else {
        feedback("auth-message", "Waiting for Google…");
        helpTimer = setTimeout(() => {
          feedback("auth-message", "If Google didn’t open, restart sign-in. If this keeps happening, try opening Day Rating in Safari. Local entries may be separate there.");
          $("restart-signin").hidden = false;
        }, 8000);
        const result = await auth.signInWithPopup(googleProvider());
        clearTimeout(helpTimer);
        dialog.close();
        showTab("settings");
        await enterAccount(result.user, true);
      }
    } catch (error) {
      feedback(dialog.open ? "auth-message" : "account-message", accountError(error), true);
    } finally {
      clearTimeout(helpTimer);
      $("restart-signin").hidden = true;
      busy = false;
      $("submit-auth").disabled = $("cancel-auth").disabled = $("trust").disabled = false;
    }
  };
  bindAction("logout", () => logout());
  bindAction("transfer", transferLocal);
}
async function enterAccount(user, offer) {
  $("invitation").hidden = $("guest-actions").hidden = true;
  $("user-actions").hidden = false;
  $("identity").textContent = [user.displayName, user.email].filter(Boolean).join(" · ");
  $("danger-zone").hidden = !usesGoogle(user);
  feedback("account-message");
  if (!usesGoogle(user) || !user.emailVerified) {
    $("account-details").textContent = "Sign out and continue with a verified Google account to sync.";
    notice("Local journal only. Switch accounts in Settings.");
    await refresh(true);
    setReady(true);
    return;
  }
  setReady(false);
  $("editor").close();
  $("editor-form").reset();
  selectedDate = null;
  displayJournal([], true);
  $("chart").replaceChildren();
  $("chart-selected").hidden = true;
  $("account-details").textContent = "Google · " + (trusted ? "Trusted device" : "Online session only");
  $("cloud-actions").hidden = false;
  notice("Opening your cloud journal…");
  cloud = new CloudJournal(user, trusted);
  journal = cloud;
  guestEntries().catch(error => feedback("account-message", accountError(error), true));
  renderSync();
  try { await cloud.start(offer); }
  catch (error) { cloud.fail(error); }
}
async function startAccounts() {
  $("sync-status").onclick = $("sync-chip").onclick = () => {
    renderSync();
    $("sync-dialog").showModal();
  };
  $("sync-google").onclick = () => {
    $("sync-dialog").close();
    $("guest-actions").querySelector("button").click();
  };
  $("sync-retry").onclick = () => cloud.retrySync();
  $("close-sync").onclick = () => $("sync-dialog").close();
  for (const event of ["online", "offline"]) {
    window.addEventListener(event, () => {
      if (cloud) {
        cloud.online = event === "online" && [cloud.primary, cloud.historySnapshot].every(s => s && !s.metadata.fromCache);
      }
      renderSync();
    });
  }
  renderSync();
  const rows = await loadLocal();
  for (const row of rows) {
    if (row.deletedAt && Date.now() - row.deletedAt >= retention) await writeLocal([], row.date);
  }
  if (!window.dayRatingConfig) {
    feedback("account-message", "Cloud accounts are not configured in this preview. Local journaling is available.");
  } else {
    try {
      // A single journal tab prevents account switches during offline writes or cache cleanup.
      if (!navigator.locks || !await new Promise((resolve, reject) => {
        navigator.locks.request("day-rating-session", { ifAvailable: true }, lock => {
          resolve(Boolean(lock));
          if (lock) return new Promise(() => {});
        }).catch(reject);
      })) {
        notice("Close other Day Rating tabs and reload to use accounts. Local journal only.", true);
      } else {
        firebase.initializeApp(window.dayRatingConfig);
        auth = firebase.auth();
        if (window.dayRatingConfig.projectId === "demo-day-rating" &&
            ["localhost", "127.0.0.1"].includes(location.hostname)) {
          auth.useEmulator("http://127.0.0.1:9099", { disableWarnings: true });
          firebase.firestore().useEmulator("127.0.0.1", 8080);
        }
        bindAccounts();
        const user = await new Promise((resolve, reject) => {
          auth.onAuthStateChanged(value => {
            if (cloud && !cloud.closed && value?.uid !== cloud.uid) location.reload();
            resolve(value);
          }, reject);
        });
        if (user) {
          trusted = true;
          await enterAccount(user, false);
          return;
        }
        $("guest-actions").hidden = false;
        $("invitation").hidden = Boolean(localStorage.getItem(inviteKey));
      }
    } catch (error) {
      notice("Account unavailable · " + accountError(error), true);
      if (cloud) return;
    }
  }
  await refresh(true);
  setReady(true);
}
