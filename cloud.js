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
    this.failed = true;
    $("sync-status").textContent = "Couldn't sync · " + accountError(error);
    notice("Couldn't sync · Check Settings", true);
  }
  receive(snapshot) {
    if (this.closed) return;
    const wasPending = this.pending;
    this.pending = snapshot.metadata.hasPendingWrites;
    this.online = !snapshot.metadata.fromCache && navigator.onLine;
    if (!this.ready && !this.online && (!this.persistent || snapshot.empty && !localStorage.getItem("journal-ready-" + this.uid))) {
      notice("Waiting for a connection to load your journal…");
      return;
    }
    const rows = cloudRows(snapshot);
    const today = entries.find(row => row.date === dateKey());
    const draft = $("today-notes").value !== (today?.notes || "") ||
      Number($("today-rating").value) !== (today?.rating ?? 50);
    displayJournal(rows, !this.ready || !draft);
    if (!this.ready) {
      this.ready = true;
      setReady(true);
    }
    const status = this.pending ? "Sync pending" : this.online ? "Synced" : "Offline";
    if (!this.failed) {
      $("sync-status").textContent = status;
      notice(status === "Synced" ? "" : status);
    }
    if (this.online && !this.pending && !this.failed) {
      if (this.persistent) localStorage.setItem("journal-ready-" + this.uid, "1");
      $("last-sync").textContent = "Last synced " + new Date().toLocaleString();
      if (wasPending && !this.failed) toastMessage("All changes synced");
      if (!this.checked) {
        this.checked = true;
        this.maintenance(rows).catch(error => feedback("account-message", accountError(error), true));
      }
    }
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
    const local = (await loadLocal()).filter(row => !row.deletedAt);
    if (this.closed || !local.length) return;
    $("transfer").hidden = false;
    if (this.offer) {
      while (busy && !this.closed) await new Promise(resolve => setTimeout(resolve, 100));
      if (!this.closed) $("transfer").click();
    }
  }
  async load() {
    return cloudRows(await this.collection.get({ source: "cache" }));
  }
  async write(records, deleteDate, bulk = false) {
    if (this.closed || !this.ready || auth.currentUser?.uid !== this.uid) throw new Error("Reopen your account first.");
    if ((!this.persistent || bulk) && (!navigator.onLine || !this.online)) throw new Error("Reconnect before saving or importing.");
    this.failed = false;
    this.writing++;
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
        this.pending = true;
        result.catch(error => this.fail(error));
        await this.load();
      }
    } catch (error) {
      this.fail(error);
      throw error;
    } finally { this.writing--; }
  }
}

async function transferLocal() {
  if (!cloud.online || cloud.pending || cloud.closed) throw new Error("Wait for sync to finish before transferring.");
  const local = (await loadLocal()).filter(row => !row.deletedAt);
  if (!local.length || !confirm("Bring your entries with you? Transfer " + local.length +
    " local entries to " + auth.currentUser.email + "? Cancel to decide later.")) return;
  const existing = new Map(cloudRows(await cloud.collection.get({ source: "server" })).map(row => [row.date, row]));
  const conflicts = local.filter(row => existing.has(row.date) && !sameEntry(existing.get(row.date), row));
  const replace = !conflicts.length || confirm("Replace " + conflicts.length +
    " conflicting cloud entries (including deleted dates) with local copies? Cancel to skip conflicts.");
  const chosen = local.filter(row => replace || !conflicts.includes(row));
  for (let offset = 0; offset < chosen.length; offset += 100) {
    const group = chosen.slice(offset, offset + 100);
    await cloud.store.runTransaction(async tx => {
      const docs = await Promise.all(group.map(row => tx.get(cloud.collection.doc(row.date))));
      docs.forEach((doc, i) => {
        const row = group[i], previous = existing.get(row.date);
        if (doc.exists && sameEntry(doc.data(), row)) return;
        if (doc.exists !== Boolean(previous) || (previous && (doc.data().rating !== previous.rating ||
            doc.data().notes !== previous.notes || Boolean(doc.data().deletedAt) !== Boolean(previous.deletedAt)))) {
          throw new Error("Cloud entry changed during transfer. Review and retry. Local copies are safe.");
        }
        tx.set(doc.ref, cloudData(row));
      });
    });
  }
  const verified = new Map(cloudRows(await cloud.collection.get({ source: "server" })).map(row => [row.date, row]));
  if (!chosen.every(row => sameEntry(verified.get(row.date), row))) throw new Error("Transfer not verified. Local copies retained.");
  feedback("account-message", chosen.length + " entries verified. " + (local.length - chosen.length) + " skipped.");
  if (chosen.length && confirm("Transfer verified. Remove only the matching transferred copies from this device's guest journal?")) {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const row of chosen) {
        const request = store.get(row.date);
        request.onsuccess = () => { if (sameEntry(request.result, row)) store.delete(row.date); };
      }
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    $("transfer").hidden = !(await loadLocal()).some(row => !row.deletedAt);
  }
}

async function logout(deletion = false) {
  if (cloud?.pending || cloud?.writing) throw new Error("Reconnect and wait for pending entries to sync before signing out.");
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
