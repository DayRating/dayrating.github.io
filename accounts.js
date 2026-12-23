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
    "auth/invalid-credential": "Check your email and password.",
    "auth/email-already-in-use": "This email already has an account. Try signing in.",
    "auth/weak-password": "Choose a stronger password of at least six characters.",
    "auth/network-request-failed": "Connect to the internet and try again.",
    "auth/too-many-requests": "Too many attempts. Please try again later.",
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
function openAuth(mode) {
  const form = $("account-form");
  form.dataset.mode = mode;
  const erase = mode === "erase", reset = mode === "reset";
  $("account-title").textContent = { create: "Create account", login: "Sign in", reset: "Reset password", erase: "Delete account" }[mode];
  $("account-help").textContent = erase ? "Enter your password to permanently delete your cloud journal and account. Local guest entries will remain."
    : reset ? "We'll send a reset link if the account exists."
    : "Verify your email to sync your journal. Only trust a private device. On shared devices, stay online and sign out before leaving.";
  $("email").readOnly = erase;
  if (erase) $("email").value = auth.currentUser.email;
  $("password").value = "";
  $("password").autocomplete = mode === "create" ? "new-password" : "current-password";
  $("password-label").hidden = $("password").disabled = reset;
  $("trust-label").hidden = erase || reset;
  $("forgot").hidden = mode !== "login";
  $("submit-auth").textContent = reset ? "Send reset link" : $("account-title").textContent;
  feedback("auth-message");
  if (!$("account-dialog").open) $("account-dialog").showModal();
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
  $("forgot").onclick = () => openAuth("reset");
  $("cancel-auth").onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  dialog.onclose = () => { $("password").value = ""; };
  $("account-form").onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const mode = event.target.dataset.mode;
    const email = $("email").value.trim(), password = $("password").value;
    busy = true;
    $("submit-auth").disabled = $("cancel-auth").disabled = $("forgot").disabled = true;
    feedback("auth-message");
    try {
      if (mode === "reset") {
        await auth.sendPasswordResetEmail(email);
        openAuth("login");
        feedback("auth-message", "Check your email for a reset link.");
      } else if (mode === "erase") {
        if (confirm("Permanently delete this account and all its cloud entries? This cannot be undone.")) await logout(password);
      } else {
        trusted = $("trust").checked;
        await auth.setPersistence(trusted ? "local" : "none");
        const result = mode === "create" ? await auth.createUserWithEmailAndPassword(email, password)
          : await auth.signInWithEmailAndPassword(email, password);
        dialog.close();
        showTab("settings");
        await enterAccount(result.user, true);
        if (mode === "create") await sendVerification();
      }
    } catch (error) {
      feedback(dialog.open ? "auth-message" : "account-message", accountError(error), true);
    } finally {
      busy = false;
      $("submit-auth").disabled = $("cancel-auth").disabled = $("forgot").disabled = false;
    }
  };
  bindAction("resend", sendVerification);
  bindAction("verified", async () => {
    const user = auth.currentUser;
    await user.reload();
    if (!user.emailVerified) throw new Error("Open the link in your email first.");
    await user.getIdToken(true);
    await enterAccount(user, true);
  });
  bindAction("logout", () => logout());
  bindAction("transfer", transferLocal);
}
async function sendVerification() {
  await auth.currentUser.sendEmailVerification();
  feedback("account-message", "Verification email sent. Check your inbox and spam folder.");
}
async function enterAccount(user, offer) {
  $("invitation").hidden = $("guest-actions").hidden = true;
  $("user-actions").hidden = false;
  $("identity").textContent = user.email;
  $("verify-actions").hidden = user.emailVerified;
  feedback("account-message");
  if (!user.emailVerified) {
    $("account-details").textContent = "Verify your email to enable sync. Until then, you're using the local journal.";
    notice("Using local entries · Verify email in Settings to enable sync.");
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
  $("account-details").textContent = "Email verified · " + (trusted ? "Trusted device" : "Online session only");
  $("storage-description").textContent = "Entries sync to your account. Sync also copies deletions. Export a CSV if you want an independent backup.";
  $("cloud-actions").hidden = false;
  notice("Opening your cloud journal…");
  cloud = new CloudJournal(user, trusted);
  journal = cloud;
  await cloud.start(offer);
}
async function startAccounts() {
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
