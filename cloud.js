"use strict";

function cloudRows(snapshot) {
  return snapshot.docs.map(doc => {
    const data = doc.data({ serverTimestamps: "estimate" });
    return { date: doc.id, rating: data.rating, notes: data.notes, deletedAt: data.deletedAt?.toMillis() || null };
  }).reverse();
}
function archiveRows(snapshot) {
  return snapshot.docs.map(doc => {
    const data = doc.data({ serverTimestamps: "estimate" });
    return { ...data, archiveId: doc.id, deletedAt: data.deletedAt.toMillis() };
  });
}
function cloudData(row) {
  const now = firebase.firestore.FieldValue.serverTimestamp();
  return { rating: row.rating, notes: row.notes || "", deletedAt: row.deletedAt ? now : null, updatedAt: now };
}
function sameEntry(a, b) {
  return a && a.rating === b.rating && (a.notes || "") === (b.notes || "") && !a.deletedAt;
}

function renderSync() {
  const connected = cloud?.online && navigator.onLine;
  const pending = cloud && Math.max(cloud.pendingCount || 0, cloud.queued, Number(cloud.pending));
  const state = !cloud ? "guest" : cloud.failed ? "failed"
    : !cloud.ready && navigator.onLine ? "connecting"
    : !connected ? (pending || cloud.writing ? "waiting" : "offline")
    : cloud.transferring || cloud.writing || pending ? "syncing" : "synced";
  const canSignIn = !cloud && !$("guest-actions").hidden;
  const states = {
    guest: ["Guest · Device only", "Your guest entries are saved only on this device." +
      (canSignIn ? " Sign in to access them across devices." : "")],
    connecting: ["Connecting…", "Waiting for the server to confirm your journal."],
    failed: ["⚠ Sync failed", (connected ? "Online" : "Disconnected") + " · " + cloud?.failed],
    waiting: ["Offline · " + (pending || 1) + " pending", cloud?.persistent
      ? "Your changes are saved on this device. They’ll sync when you reconnect with the app open." : "Keep this window open and reconnect to finish saving."],
    syncing: ["↻ Online · Syncing", "Keep Day Rating open until the server confirms your changes."],
    offline: [cloud?.persistent && cloud.ready ? "Offline · Saved locally" : "Offline · Reconnect",
      cloud?.persistent && cloud.ready ? "You can edit offline." : "Reconnect to load and edit your journal."],
    synced: ["✓ Online · Synced", "Your entries are saved to your Google account."]
  };
  const [label, detail] = states[state];
  for (const id of ["sync-chip", "sync-label", "sync-status"]) {
    $(id).dataset.state = state;
    $(id).textContent = label;
  }
  $("sync-label").textContent = {
    guest: "Guest mode", synced: "✓ All entries synced", waiting: "Offline",
    offline: "Offline", connecting: "Connecting…", syncing: "Syncing…", failed: "Sync failed"
  }[state];
  $("sync-detail").textContent = detail;
  $("sync-google").hidden = !canSignIn;
  $("sync-retry").hidden = state !== "failed";
  $("sync-retry").disabled = !navigator.onLine || Boolean(cloud?.retrying || cloud?.writing);
  $("sync-info").hidden = !cloud;
  if (cloud) {
    $("sync-pending-row").hidden = !pending && !cloud.writing;
    $("sync-pending").textContent = pending || Number(Boolean(cloud.writing));
    $("sync-time").textContent = $("last-sync").textContent.replace(/^Last synced /, "") || "Not yet this session";
    $("sync-edit-row").hidden = state === "waiting";
    $("sync-edit").textContent = cloud.persistent ? (cloud.ready ? "Enabled" : "After first sync") : "Unavailable";
  }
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
    this.archive = this.profile.collection("deletedEntries");
    this.archived = [];
    this.pending = false;
    this.online = false;
    this.ready = false;
    this.writing = 0;
    this.queued = 0;
  }
  async start(offer) {
    this.offer = offer;
    if (this.persistent && !this.started) await this.store.enablePersistence();
    this.started = true;
    const listen = (collection, key) => collection.onSnapshot({ includeMetadataChanges: true },
      snapshot => {
        this[key] = snapshot;
        if (this.primary && this.historySnapshot) this.receive(this.primary);
      }, error => {
        this.online = false;
        this.ready = false;
        setReady(false);
        this.fail(error);
      });
    const main = listen(this.collection, "primary");
    const archive = listen(this.archive, "historySnapshot");
    this.stop = () => { main(); archive(); };
  }
  async retrySync() {
    if (this.retrying || this.closed || !this.failed || auth.currentUser?.uid !== this.uid) return;
    this.retrying = true;
    try {
      if (this.retryWrite && this.ready) {
        const retry = this.retryWrite;
        this.failed = false;
        await retry();
      } else {
        this.stop?.();
        this.primary = this.historySnapshot = null;
        this.failed = false;
        renderSync();
        await this.start(this.offer);
      }
    } catch (error) {
      if (!this.failed) this.fail(error);
    } finally {
      this.retrying = false;
      renderSync();
    }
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
    const snapshots = [snapshot, this.historySnapshot];
    this.pending = snapshots.some(s => s.metadata.hasPendingWrites);
    this.pendingCount = snapshots.reduce((sum, s) => sum + s.docs.filter(d => d.metadata.hasPendingWrites).length, 0);
    this.online = snapshots.every(s => !s.metadata.fromCache) && navigator.onLine;
    this.archived = archiveRows(this.historySnapshot);
    if (!this.ready && !this.online && (!this.persistent || snapshot.empty && !localStorage.getItem("journal-ready-" + this.uid))) {
      notice("Waiting for a connection to load your journal…");
      renderSync();
      return;
    }
    const rows = cloudRows(snapshot).concat(this.archived);
    if (this.pending && !this.online && this.persistent) this.announceSync = true;
    const today = entries.find(row => row.date === dateKey());
    const draft = $("today-notes").value !== (today?.notes || "") ||
      Number($("today-rating").value) !== (today?.rating ?? 50);
    displayJournal(rows, !this.ready || !draft);
    if (!this.ready) {
      this.ready = true;
      setReady(true);
    }
    notice();
    if (this.online && !this.pending && !this.failed && !this.queued) {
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
      const ref = row.archiveId ? this.archive.doc(row.archiveId) : this.collection.doc(row.date);
      await this.store.runTransaction(async tx => {
        const current = (await tx.get(ref)).data();
        if (current?.deletedAt && current.deletedAt.toMillis() === row.deletedAt) tx.delete(ref);
      });
    }
    if (!this.offer || localStorage.getItem("keep-guest-" + this.uid) || !(await guestEntries()).length) return;
    while (!this.closed && (busy || !this.online || this.pending || document.querySelector("dialog[open]"))) {
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (!this.closed && this.offer) {
      this.offer = false;
      $("transfer").click();
    }
  }
  async load() {
    const [main, archive] = await Promise.all([this.collection, this.archive].map(c => c.get({ source: "cache" })));
    return cloudRows(main).concat(archiveRows(archive));
  }
  async changeDeleted(row, permanent, expected) {
    requireTransferConnection();
    this.writing++;
    renderSync();
    try {
      await this.store.runTransaction(async tx => {
        const target = this.collection.doc(row.date);
        const source = row.archiveId ? this.archive.doc(row.archiveId) : target;
        const data = (await tx.get(source)).data();
        const changed = new Error("This entry changed. Check Recently Deleted and try again.");
        if (!retained(data) || data.deletedAt.toMillis() !== row.deletedAt || !equalContent(data, row)) throw changed;
        if (permanent) {
          tx.delete(source);
          return;
        }
        if (row.archiveId) {
          const current = (await tx.get(target)).data();
          const active = current && !current.deletedAt;
          if (active && (!expected || !equalContent(current, expected))) throw changed;
          if (!active && expected) throw changed;
          if (current && (!current.deletedAt || retained(current))) {
            tx.set(this.archive.doc(), archivedData(row.date, current, "account"));
          }
          tx.delete(source);
        }
        tx.set(target, cloudData({ ...row, deletedAt: null }));
      });
    } finally { this.writing--; renderSync(); }
  }
  async write(records, deleteDate, bulk = false) {
    if (this.closed || !this.ready || auth.currentUser?.uid !== this.uid) throw new Error("Reopen your account first.");
    if ((!this.persistent || bulk) && (!navigator.onLine || !this.online)) throw new Error("Reconnect before saving or importing.");
    this.failed = false;
    this.retryWrite = null;
    const attempt = this.latestWrite = Symbol();
    let offset = 0;
    const rejectWrite = (error, start) => {
      if (this.closed) return;
      if (attempt !== this.latestWrite) {
        toastMessage("An earlier change failed to sync. Review your journal.");
        return;
      }
      // Retry only uncommitted batches from this session.
      this.retryWrite = () => this.write(records.slice(start), start ? null : deleteDate, bulk);
      this.fail(error);
    };
    this.writing++;
    renderSync();
    try {
      for (; offset < Math.max(1, records.length); offset += 200) {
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
        const start = offset;
        result.catch(error => rejectWrite(error, start)).finally(() => {
          this.queued--;
          if (!this.queued && this.online && !this.pending && !this.failed) {
            $("last-sync").textContent = "Last synced " + new Date().toLocaleString();
          }
          renderSync();
        });
        await this.load();
      }
    } catch (error) {
      rejectWrite(error, offset);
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
      for (const collection of [cloud.collection, cloud.archive]) while (true) {
        const page = await collection.limit(200).get({ source: "server" });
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
