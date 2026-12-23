"use strict";

// Injected only by preview.py --test at a temporary loopback origin.
async function runAccountChecks() {
  function check(condition, message) {
    if (!condition) throw new Error(message);
  }
  async function wait(condition, step) {
    for (let i = 0; i < 600; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error("Timeout during " + step + " " + $("transfer-title").textContent + " " + $("transfer-result").textContent);
  }
  async function denied(action) {
    try { await action; }
    catch (error) { if (error.code === "permission-denied") return; throw error; }
    throw new Error("Database rules allowed a forbidden operation");
  }
  check(location.hostname === "127.0.0.1" && window.dayRatingConfig?.projectId === "demo-day-rating", "Requires local demo");
  await wait(() => !$("today-save").disabled, "startup");
  const email = sessionStorage.email ||= "demo" + Date.now() + "@example.test";
  // The Auth emulator accepts simulated Google credentials. Never use live accounts here.
  const credential = () => firebase.auth.GoogleAuthProvider.credential(JSON.stringify({
    sub: email, email, email_verified: true
  }));
  auth.signInWithPopup = provider => {
    check(provider.providerId === "google.com", "Expected Google provider");
    return auth.signInWithCredential(credential());
  };
  const row = { date: "2024-03-02", rating: 85, notes: "sample" };
  function action(label) {
    const button = [...$("transfer-actions").children].find(node => node.textContent.startsWith(label));
    check(button, "Missing action " + label);
    button.click();
  }
  async function screen(title) {
    await wait(() => $("transfer-dialog").open && $("transfer-title").textContent === title && !cloud.transferring, title);
    check($("transfer-dialog").scrollWidth <= $("transfer-dialog").clientWidth + 1, "Transfer dialog overflows");
  }
  async function largeTransfers() {
    const sample = Array.from({ length: 1000 }, (_, i) => ({
      date: dateKey(new Date(2015, 0, 1 + i)), rating: i % 101, notes: "Day " + i
    }));
    const realCopy = copyGroup;
    const realRead = accountRows;
    for (const size of [100, 250, 1000]) {
      await writeLocal(sample.slice(0, size));
      await guestEntries();
      $("transfer").click();
      await screen("Bring your journal with you");
      action("Review and transfer");
      let copied = 0;
      copyGroup = async (group, existing) => {
        if (size === 250 && copied === 100) throw new Error("Simulated interruption");
        await realCopy(group, existing);
        copied += group.length;
      };
      // Simulate a listener whose collection result lags the committed transaction.
      if (size === 100) accountRows = async () => {
        const rows = await realRead();
        rows.delete(sample[0].date);
        return rows;
      };
      action("Transfer ");
      if (size === 250) {
        await screen("Transfer incomplete");
        check((await loadLocal()).length === size, "Interrupted transfer lost guest entries");
        copyGroup = realCopy;
        action("Retry transfer");
        await screen("Bring your journal with you");
        action("Review and transfer");
        action("Transfer 50 entries");
      }
      await screen("Transfer complete");
      copyGroup = realCopy;
      accountRows = realRead;
      check((await loadLocal()).length === size, "Guest copies lost");
      const saved = await accountRows();
      check(sample.slice(0, size).every(item => sameEntry(saved.get(item.date), item)), "Missing cloud data");
      action("View journal");
    }
  }
  async function submit(mode) {
    document.querySelector("#settings [data-account=" + mode + "]").click();
    if (mode === "google" && !sessionStorage.stage) $("trust").click();
    await wait(() => !$("submit-auth").disabled, "sign-in preparation");
    $("submit-auth").click();
  }
  showTab("settings");
  if (!sessionStorage.stage) {
    check($("sync-chip").dataset.state === "guest", "Guest status");
    $("sync-chip").click();
    check($("sync-dialog").open && $("sync-detail").textContent.includes("guest"), "Guest help");
    $("close-sync").click();
    check(!auth.currentUser && !(await loadLocal()).length, "Use an empty test origin");
    await writeLocal([row]);
    await refresh(true);
    window.confirm = () => false;
    await submit("google");
    await wait(() => !busy && auth.currentUser, "Google registration");
    const path = "users/" + auth.currentUser.uid + "/entries/" + row.date;
    // A second client can check rules without starting the primary persistent store.
    const other = firebase.initializeApp(window.dayRatingConfig, "second").firestore();
    other.useEmulator("127.0.0.1", 8080, { mockUserToken: { sub: auth.currentUser.uid, email_verified: false } });
    await denied(other.doc(path).get({ source: "server" }));
    await screen("Bring your journal with you");
    action("Maybe later");
    check(!entries.length, "Declining should retain local data only");
    window.confirm = () => true;
    $("transfer").click();
    await screen("Bring your journal with you");
    action("Review and transfer");
    action("Transfer 1 entry");
    await screen("Transfer complete");
    check((await loadLocal()).length === 1, "Transfer should retain the guest copy");
    action("View journal");
    await wait(() => entries.length === 1, "account after transfer");
    await cloud.maintenance(entries);
    check(!$("transfer-dialog").open, "Duplicate prompt");
    showTab("settings");
    $("transfer").click();
    await screen("Already in your account");
    action("Manage 1 matching");
    action("Remove matching copies");
    await screen("Cleanup complete");
    action("Close");
    check(!(await loadLocal()).length, "Matching local copy should be removed");
    const forbidden = cloud.store.doc("users/another-user/entries/" + row.date);
    await denied(forbidden.get({ source: "server" }));
    await denied(forbidden.set(cloudData(row)));
    await denied(cloud.store.doc(path).set(cloudData({ ...row, rating: 101 })));
    const second = firebase.initializeApp(window.dayRatingConfig, "device").firestore();
    second.useEmulator("127.0.0.1", 8080, { mockUserToken: { sub: auth.currentUser.uid, email_verified: true } });
    await second.doc(path).set(cloudData({ ...row, rating: 56 }));
    await wait(() => entries[0]?.rating === 56, "second device");
    await writeLocal([row]);
    await guestEntries();
    $("transfer").click();
    await screen("Bring your journal with you");
    action("Review and transfer");
    check($("transfer-body").querySelector("input:checked").value === "account", "Unsafe default");
    const missing = await unmatchedEntries([row]);
    check(missing[0] === row.date, "Real mismatch must be reported");
    const cleanupBlocked = await removeGuestCopies([row]).then(() => false, () => true);
    check(cleanupBlocked, "Do not remove a mismatched guest entry");
    check((await loadLocal()).length === 1, "Mismatch lost guest copy");
    $("transfer-body").querySelector("input[value=guest]").click();
    const originalCopy = copyGroup;
    copyGroup = async () => {};
    action("Transfer 1 entry");
    await screen("Transfer incomplete");
    check($("transfer-body").textContent.includes(row.date), "Mismatch date must be visible");
    check((await loadLocal()).length === 1, "Failed verification must retain local data");
    copyGroup = originalCopy;
    action("Retry transfer");
    await screen("Bring your journal with you");
    action("Review and transfer");
    $("transfer-body").querySelector("input[value=guest]").click();
    action("Transfer 1 entry");
    await screen("Transfer complete");
    action("View journal");
    await wait(() => entries[0]?.rating === row.rating, "chosen guest version");
    await removeGuestCopies([row]);
    showTab("settings");
    await cloud.store.disableNetwork();
    await wait(() => $("sync-chip").dataset.state === "offline", "offline status");
    await cloud.write([{ ...row, rating: 73 }]);
    await wait(() => cloud.pending && entries[0]?.rating === 73, "offline edit");
    showConfirmation(true);
    check($("entry-confirmation").textContent.includes("Saved on this device"), "Local save notification");
    check($("sync-chip").dataset.state === "waiting", "Waiting status");
    $("logout").click();
    await wait(() => !busy, "pending sign-out");
    check($("account-message").textContent.includes("pending"), "Should block sign-out");
    sessionStorage.stage = "reload";
    location.reload();
    return;
  }
  if (sessionStorage.stage === "reload") {
    await wait(() => cloud?.online && !cloud.pending && entries[0]?.rating === 73, "offline replay");
    const doc = await cloud.collection.doc(row.date).get({ source: "server" });
    check(doc.data().rating === 73, "Server did not receive edit");
    check($("sync-chip").dataset.state === "synced", "Server confirmation");
    await cloud.write([{ ...row, deletedAt: Date.now() }]);
    await wait(() => deleted.length === 1 && !entries.length, "delete");
    document.querySelector("#trash-list button").click();
    await wait(() => entries.length === 1 && !cloud.pending && !cloud.writing, "restore");
    sessionStorage.stage = "logout";
    $("logout").click();
    return;
  }
  if (sessionStorage.stage === "logout") {
    check(!auth.currentUser && !entries.length, "Guest isolation failed");
    await submit("google");
    await wait(() => cloud?.online && entries.length === 1 && !busy, "login");
    check(!trusted, "Shared device persisted session");
    await cloud.store.disableNetwork();
    await wait(() => !cloud.online, "shared device offline");
    check(await cloud.write([row]).then(() => false, () => true), "Shared session must require a connection");
    await cloud.store.enableNetwork();
    await wait(() => cloud.online, "shared device reconnect");
    await denied(cloud.write([{ ...row, rating: 101 }]));
    check($("sync-chip").dataset.state === "failed", "Write failure status");
    await cloud.write([row]);
    await wait(() => $("sync-chip").dataset.state === "synced", "retry write");
    await largeTransfers();
    window.confirm = () => true;
    sessionStorage.stage = "erase";
    const user = auth.currentUser;
    user.reauthenticateWithPopup = provider => {
      check(provider.providerId === "google.com", "Google reauthentication required");
      return user.reauthenticateWithCredential(credential());
    };
    sessionStorage.originalUid = user.uid;
    await submit("erase");
    return;
  }
  check(!auth.currentUser, "Still signed in after account deletion");
  const fresh = await auth.signInWithCredential(credential());
  check(fresh.user.uid !== sessionStorage.originalUid, "Account remains");
  await fresh.user.delete();
  sessionStorage.clear();
  return "PASS";
}
addEventListener("load", () => runAccountChecks()
  .then(result => { if (result) notice(result); })
  .catch(error => notice("FAIL " + error.message, true)));
