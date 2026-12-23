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
    const original = removeGuestCopies;
    await writeLocal(sample);
    await guestEntries();
    removeGuestCopies = async () => { throw new Error("Interrupted after commit"); };
    $("transfer").click();
    await screen("Merge your guest entries?");
    action("Merge entries");
    await screen("Merge incomplete");
    check((await loadLocal()).length === sample.length, "Unverified cleanup");
    removeGuestCopies = original;
    action("Retry");
    await screen("Merge your guest entries?");
    action("Merge entries");
    await screen("Merge complete");
    check(!(await loadLocal()).length && entries.length === 1001, "Large merge retry");
    action("Done");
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
    check(!$("sync-google").hidden && $("sync-info").hidden, "Guest actions");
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
    await denied(other.doc("users/" + auth.currentUser.uid + "/deletedEntries/test").get({ source: "server" }));
    await screen("Merge your guest entries?");
    action("Keep separate");
    check(!entries.length && (await loadLocal()).length === 1, "Decline must keep guest entries");
    cloud.offer = true;
    await cloud.maintenance([]);
    check(!$("transfer-dialog").open, "Declined prompt repeated");
    window.confirm = () => true;
    async function merge(sample) {
      await writeLocal(sample);
      await guestEntries();
      $("transfer").click();
      await screen("Merge your guest entries?");
      action("Merge entries");
      await screen("Merge complete");
      check(!(await loadLocal()).length, "Merged copies left behind");
      action("Done");
    }
    await merge([row]);
    await wait(() => entries.length === 1, "new entry");
    await merge([row]);
    check(!deleted.length && entries.length === 1, "Duplicate active");
    const forbidden = cloud.store.doc("users/another-user/entries/" + row.date);
    await denied(forbidden.get({ source: "server" }));
    await denied(forbidden.set(cloudData(row)));
    const otherArchive = cloud.store.doc("users/another-user/deletedEntries/test");
    await denied(otherArchive.get({ source: "server" }));
    await denied(otherArchive.set(archivedData(row.date, row, "guest")));
    await denied(cloud.archive.doc("invalid").set(archivedData(row.date, row, "invalid")));
    await denied(cloud.store.doc(path).set(cloudData({ ...row, rating: 101 })));
    const second = firebase.initializeApp(window.dayRatingConfig, "device").firestore();
    second.useEmulator("127.0.0.1", 8080, { mockUserToken: { sub: auth.currentUser.uid, email_verified: true } });
    await second.doc(path).set(cloudData({ ...row, rating: 56 }));
    await wait(() => entries[0]?.rating === 56, "second device");
    await second.doc(path).set(cloudData(row));
    await wait(() => entries[0]?.rating === row.rating, "second device reset");
    const different = { ...row, notes: "different" };
    await merge([different]);
    await wait(() => deleted.length === 1, "conflict");
    check(entries[0].notes === row.notes && deleted[0].source === "guest", "Account must win");
    document.querySelector("#trash-list button").click();
    await wait(() => $("swap-dialog").open, "swap confirmation");
    document.querySelector("#swap-dialog [value=restore]").click();
    await wait(() => entries[0]?.notes === different.notes && deleted[0]?.notes === row.notes && !cloud.writing, "swap");
    document.querySelector("#trash-list .danger").click();
    await wait(() => !deleted.length && !cloud.writing, "permanent removal");
    await cloud.write([{ ...different, deletedAt: Date.now() }]);
    await wait(() => !entries.length && deleted.length && !cloud.pending, "account deletion");
    const timestamp = deleted[0].deletedAt;
    await merge([different]);
    check(!entries.length && deleted[0].deletedAt === timestamp, "Deleted duplicate revived");
    await merge([row]);
    await wait(() => entries.length === 1 && deleted[0]?.archiveId, "reuse deleted date");
    check(deleted[0].deletedAt === timestamp, "Retention reset");
    document.querySelector("#trash-list .danger").click();
    await wait(() => !deleted.length && !cloud.writing, "archive cleanup");
    showTab("settings");
    await cloud.store.disableNetwork();
    await wait(() => $("sync-chip").dataset.state === "offline", "offline status");
    await cloud.write([{ ...row, rating: 73 }]);
    await wait(() => cloud.pending && entries[0]?.rating === 73, "offline edit");
    showConfirmation(true);
    check($("entry-confirmation").textContent.includes("Saved on this device"), "Local save notification");
    check($("sync-chip").dataset.state === "waiting", "Waiting status");
    $("sync-status").click();
    check($("sync-dialog").open && $("sync-pending").textContent === "1", "Offline pending count");
    $("close-sync").click();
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
    check(!$("sync-retry").hidden && $("sync-google").hidden, "Failure actions");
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
