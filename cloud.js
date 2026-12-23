"use strict";

function cloudRows(snapshot) {
  return snapshot.docs.map(doc => {
    const data = doc.data({ serverTimestamps: "estimate" });
    return { date: doc.id, rating: data.rating, notes: data.notes, deletedAt: data.deletedAt?.toMillis() || null };
  }).reverse();
}
function cloudData(row) {
  const now = firebase.firestore.FieldValue.serverTimestamp();
  return { rating: row.rating, notes: row.notes || "", deletedAt: row.deletedAt ? now : null, updatedAt: now };
}
function sameEntry(a, b) {
  return a && a.rating === b.rating && (a.notes || "") === (b.notes || "") && !a.deletedAt;
}

function renderSync() {
  const waiting = cloud && (cloud.pending || cloud.queued);
  const connected = cloud?.online && navigator.onLine;
  const state = !cloud ? "guest" : cloud.failed ? "failed"
    : !cloud.ready && navigator.onLine ? "connecting"
    : waiting && !connected ? "waiting" : cloud.transferring && connected ? "syncing"
    : cloud.writing || waiting ? "syncing" : !connected ? "offline" : "synced";
  const states = {
    guest: ["On this device", "You’re using the guest journal. Sign in to copy entries to an account."],
    connecting: ["Connecting", "Opening your account journal. You may need a connection for the first sync."],
    failed: ["⚠ Sync failed", cloud?.failed + " Check your connection and review the entry before trying again."],
    waiting: ["◷ Waiting to sync", cloud?.persistent
      ? "Your edits are on this device. Keep Day Rating open or reopen it when connected."
      : "Keep this window open and reconnect to finish saving."],
    syncing: ["↻ Syncing", "Waiting for the server to confirm changes. Keep Day Rating open."],
    offline: ["☁ Offline", cloud?.persistent && cloud.ready
      ? "You can edit this journal offline. No changes are waiting to sync."
      : "Connect to the internet to load and edit your account journal."],
    synced: ["✓ Synced", "The server has confirmed your account journal. Guest entries are separate."]
  };
  const [label, detail] = states[state];
  $("sync-chip").dataset.state = state;
  $("sync-chip").textContent = $("sync-label").textContent = label;
  $("sync-detail").textContent = detail;
  $("sync-status").textContent = state === "failed" ? label + " · " + detail : label;
  $("waiting-count").textContent = waiting || cloud?.writing ? "Pending" : cloud?.ready && !cloud.failed ? "0" : "Unknown";
  if (state === "synced" && cloud.announceSync) {
    cloud.announceSync = false;
    toastMessage("All changes synced");
  }
}

class CloudJournal {
  constructor(user, persistent) {
    this.uid = user.uid;
    this.persistent = persistent;
    this.store = firebase.firestore();
    this.profile = this.store.collection("users").doc(this.uid);
    this.collection = this.profile.collection("entries");
    this.pending = false;
    this.online = false;
    this.ready = false;
    this.writing = 0;
    this.queued = 0;
  }
  async start(offer) {
    if (this.persistent) await this.store.enablePersistence();
    this.started = true;
    this.offer = offer;
    this.stop = this.collection.onSnapshot({ includeMetadataChanges: true },
      snapshot => this.receive(snapshot), error => {
        this.online = false;
        setReady(false);
        this.fail(error);
      });
  }
  fail(error) {
    this.failed = accountError(error);
    this.announceSync = false;
    notice();
    renderSync();
    toastMessage("Couldn’t sync · Tap Sync failed for details");
  }
  receive(snapshot) {
    if (this.closed) return;
    this.pending = snapshot.metadata.hasPendingWrites;
    this.online = !snapshot.metadata.fromCache && navigator.onLine;
    if (!this.ready && !this.online && (!this.persistent || snapshot.empty && !localStorage.getItem("journal-ready-" + this.uid))) {
      notice("Waiting for a connection to load your journal…");
      renderSync();
      return;
    }
    const rows = cloudRows(snapshot);
    if (this.pending && !this.online && this.persistent) this.announceSync = true;
    const today = entries.find(row => row.date === dateKey());
    const draft = $("today-notes").value !== (today?.notes || "") ||
      Number($("today-rating").value) !== (today?.rating ?? 50);
    displayJournal(rows, !this.ready || !draft);
    if (!this.ready) {
      this.ready = true;
      setReady(true);
    }
    $("account-count").textContent = entries.length;
    notice();
    if (this.online && !this.pending && !this.failed) {
      if (this.persistent) localStorage.setItem("journal-ready-" + this.uid, "1");
      $("last-sync").textContent = "Last synced " + new Date().toLocaleString();
      if (!this.checked) {
        this.checked = true;
        this.maintenance(rows).catch(error => feedback("account-message", accountError(error), true));
      }
    }
    renderSync();
  }
  async maintenance(rows) {
    for (const row of rows) {
      if (!row.deletedAt || Date.now() - row.deletedAt < retention) continue;
      const ref = this.collection.doc(row.date);
      await this.store.runTransaction(async tx => {
        const current = (await tx.get(ref)).data();
        if (current?.deletedAt && current.deletedAt.toMillis() === row.deletedAt) tx.delete(ref);
      });
    }
    const guest = await guestEntries();
    if (this.closed || !this.offer || !guest.length) return;
    const account = new Map(rows.map(row => [row.date, row]));
    if (guest.every(row => sameEntry(account.get(row.date), row))) return;
    while (busy && !this.closed) await new Promise(resolve => setTimeout(resolve, 100));
    if (!this.closed && this.online && !this.pending && !document.querySelector("dialog[open]")) $("transfer").click();
  }
  async load() {
    return cloudRows(await this.collection.get({ source: "cache" }));
  }
  async write(records, deleteDate, bulk = false) {
    if (this.closed || !this.ready || auth.currentUser?.uid !== this.uid) throw new Error("Reopen your account first.");
    if ((!this.persistent || bulk) && (!navigator.onLine || !this.online)) throw new Error("Reconnect before saving or importing.");
    this.failed = false;
    this.writing++;
    renderSync();
    try {
      for (let offset = 0; offset < Math.max(1, records.length); offset += 200) {
        const batch = this.store.batch();
        if (deleteDate && !offset) batch.delete(this.collection.doc(deleteDate));
        for (const row of records.slice(offset, offset + 200)) batch.set(this.collection.doc(row.date), cloudData(row));
        const result = batch.commit();
        if (bulk || !this.persistent) {
          await result;
          continue;
        }
        // Do not hold the editor open indefinitely if connectivity drops mid-save.
        if (this.online && navigator.onLine && await Promise.race([
          result.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 1800))
        ])) continue;
        this.queued++;
        result.catch(error => this.fail(error)).finally(() => {
          this.queued--;
          renderSync();
        });
        await this.load();
      }
    } catch (error) {
      this.fail(error);
      throw error;
    } finally { this.writing--; renderSync(); }
  }
}

async function logout(deletion = false) {
  if (cloud?.pending || cloud?.writing || cloud?.queued || cloud?.transferring) throw new Error("Reconnect and wait for pending entries to sync before signing out.");
  const user = auth.currentUser;
  if (deletion) {
    if (!usesGoogle(user)) throw new Error("Sign in with Google first.");
    await user.reauthenticateWithPopup(googleProvider());
    if (!cloud && user.emailVerified) throw new Error("Reload and retry deletion after signing in.");
  }
  if (cloud && !cloud.terminated) {
    if (cloud.persistent && !navigator.onLine) throw new Error("Reconnect to check pending writes before signing out.");
    setReady(false);
    cloud.closed = true;
    cloud.stop?.();
    if (cloud.started) await cloud.store.waitForPendingWrites();
    displayJournal([], true);
    $("chart").replaceChildren();
    $("editor-form").reset();
    if (deletion) {
      await cloud.profile.set({ deleting: true });
      while (true) {
        const page = await cloud.collection.limit(200).get({ source: "server" });
        if (page.empty) break;
        const batch = cloud.store.batch();
        page.docs.forEach(doc => batch.delete(doc.ref));
        await batch.commit();
      }
    }
    await cloud.store.terminate();
    cloud.terminated = true;
    cloud.erased = Boolean(deletion);
  }
  if (cloud?.persistent) {
    await cloud.store.clearPersistence();
    localStorage.removeItem("journal-ready-" + user.uid);
  }
  if (deletion && !cloud?.erased && user.emailVerified) throw new Error("Reload and retry deletion after signing in.");
  if (deletion) await user.delete();
  else await auth.signOut();
  location.reload();
}
