"use strict";

// Injected only by preview.py --test at a temporary loopback origin.
async function runAccountChecks() {
  function check(condition, message) {
    if (!condition) throw new Error(message);
  }
  async function wait(condition, step) {
    for (let i = 0; i < 150; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error("Timeout during " + step);
  }
  async function denied(action) {
    try { await action; }
    catch (error) { if (error.code === "permission-denied") return; throw error; }
    throw new Error("Database rules allowed a forbidden operation");
  }
  check(location.hostname === "127.0.0.1" && window.dayRatingConfig?.projectId === "demo-day-rating", "Requires local demo");
  await wait(() => !$("today-save").disabled, "startup");
  const email = sessionStorage.email ||= "demo" + Date.now() + "@example.test";
  const password = "syntheticpass";
  const row = { date: "2024-03-02", rating: 85, notes: "sample" };
  async function codes() {
    const response = await fetch("http://127.0.0.1:9099/emulator/v1/projects/demo-day-rating/oobCodes");
    return (await response.json()).oobCodes.filter(r => r.email === email);
  }
  function submit(mode) {
    openAuth(mode);
    $("email").value = email;
    $("password").value = password;
    $("trust").checked = mode === "create";
    $("submit-auth").click();
  }
  showTab("settings");
  if (!sessionStorage.stage) {
    check(!auth.currentUser && !(await loadLocal()).length, "Use an empty test origin");
    await writeLocal([row]);
    await refresh(true);
    submit("create");
    await wait(() => !busy && auth.currentUser, "registration");
    check(!cloud && !$("verify-actions").hidden, "Unverified user should stay local");
    const path = "users/" + auth.currentUser.uid + "/entries/" + row.date;
    // A second client can check rules without starting the primary persistent store.
    const other = firebase.initializeApp(window.dayRatingConfig, "second").firestore();
    other.useEmulator("127.0.0.1", 8080, { mockUserToken: { sub: auth.currentUser.uid, email_verified: false } });
    await denied(other.doc(path).get({ source: "server" }));
    await auth.applyActionCode((await codes())[0].oobCode);
    window.confirm = () => false;
    $("verified").click();
    await wait(() => cloud?.online && !busy && !$("transfer").hidden, "verification");
    check(!entries.length, "Declining should retain local data only");
    window.confirm = () => true;
    $("transfer").click();
    await wait(() => !busy && entries.length === 1, "transfer");
    check(!(await loadLocal()).length, "Matching local copy should be removed");
    const forbidden = cloud.store.doc("users/another-user/entries/" + row.date);
    await denied(forbidden.get({ source: "server" }));
    await denied(forbidden.set(cloudData(row)));
    await denied(cloud.store.doc(path).set(cloudData({ ...row, rating: 101 })));
    const second = firebase.initializeApp(window.dayRatingConfig, "device").firestore();
    second.useEmulator("127.0.0.1", 8080, { mockUserToken: { sub: auth.currentUser.uid, email_verified: true } });
    await second.doc(path).set(cloudData({ ...row, rating: 56 }));
    await wait(() => entries[0]?.rating === 56, "second device");
    await cloud.store.disableNetwork();
    await cloud.write([{ ...row, rating: 73 }]);
    await wait(() => cloud.pending && entries[0]?.rating === 73, "offline edit");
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
    submit("reset");
    await wait(() => !busy, "password reset");
    check((await codes()).some(code => code.requestType === "PASSWORD_RESET"), "Missing password reset");
    $("cancel-auth").click();
    submit("login");
    await wait(() => cloud?.online && entries.length === 1 && !busy, "login");
    check(!trusted, "Shared device persisted session");
    window.confirm = () => true;
    sessionStorage.stage = "erase";
    submit("erase");
    return;
  }
  check(!auth.currentUser, "Still signed in after account deletion");
  try {
    await auth.signInWithEmailAndPassword(email, password);
    throw new Error("Deleted account still works");
  } catch (error) {
    check(["auth/user-not-found", "auth/invalid-credential"].includes(error.code), error.message);
  }
  sessionStorage.clear();
  return "PASS";
}
addEventListener("load", () => runAccountChecks()
  .then(result => { if (result) notice(result); })
  .catch(error => notice("FAIL " + error.message, true)));
