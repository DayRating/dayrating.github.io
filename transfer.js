"use strict";

// Guest entries live in IndexedDB, separate from Firestore's offline account cache.
async function guestEntries() {
  const rows = (await loadLocal()).filter(row => !row.deletedAt);
  $("transfer").textContent = "Merge guest entries (" + rows.length + ")";
  $("transfer").hidden = !rows.length;
  return rows;
}

function requireTransferConnection() {
  if (!cloud.ready || cloud.closed || !cloud.online || !navigator.onLine ||
      cloud.pending || cloud.queued || cloud.writing || auth.currentUser?.uid !== cloud.uid) {
    throw new Error("Reconnect and wait until your account is synced, then try again.");
  }
}

function equalContent(a, b) {
  return a && a.rating === b.rating && (a.notes || "") === (b.notes || "");
}
function archivedData(date, data, source) {
  return { date, rating: data.rating, notes: data.notes || "", source,
    deletedAt: data.deletedAt || firebase.firestore.FieldValue.serverTimestamp() };
}
async function guestId(row) {
  const bytes = new TextEncoder().encode(JSON.stringify([row.date, row.rating, row.notes || ""]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}
function retained(data) {
  return data?.deletedAt && Date.now() - data.deletedAt.toMillis() < retention;
}

// Read all candidates before writing. Firestore retries the whole group on concurrent edits.
async function mergeGroup(rows) {
  const plans = await Promise.all(rows.map(async row => {
    const ref = cloud.collection.doc(row.date);
    const conflict = cloud.archive.doc(await guestId(row));
    const matches = cloud.archived.filter(a => a.date === row.date && equalContent(a, row) &&
      a.archiveId !== conflict.id).map(a => cloud.archive.doc(a.archiveId));
    return { row, ref, conflict, matches };
  }));
  requireTransferConnection();
  const results = await cloud.store.runTransaction(async tx => {
    const reads = await Promise.all(plans.map(({ref, conflict, matches}) =>
      Promise.all([ref, conflict, ...matches].map(r => tx.get(r)))));
    return plans.map(({row, ref, conflict}, i) => {
      const [doc, ...archives] = reads[i];
      const current = doc.data();
      const active = current && !current.deletedAt;
      if ((active || retained(current)) && equalContent(current, row)) {
        return { kind: "duplicate", ref, deleted: !active };
      }
      const match = archives.find(a => retained(a.data()) && equalContent(a.data(), row));
      if (match) return { kind: "duplicate", ref: match.ref, deleted: true };
      if (active) {
        tx.set(conflict, archivedData(row.date, row, "guest"));
        return { kind: "archived", ref: conflict, deleted: true };
      }
      if (retained(current)) tx.set(cloud.archive.doc(), archivedData(row.date, current, "account"));
      tx.set(ref, cloudData(row));
      return { kind: "added", ref, deleted: false };
    });
  });
  requireTransferConnection();
  await cloud.store.runTransaction(async tx => {
    const docs = await Promise.all(results.map(r => tx.get(r.ref)));
    docs.forEach((doc, i) => {
      const data = doc.data();
      if (!equalContent(data, rows[i]) || Boolean(data.deletedAt) !== results[i].deleted ||
          (data.date && data.date !== rows[i].date)) throw new Error("Your account changed during the merge.");
    });
  });
  requireTransferConnection();
  const removed = await removeGuestCopies(rows);
  if (removed !== rows.length) throw new Error("Some guest entries changed. Review them in Settings.");
  return results;
}

async function removeGuestCopies(rows) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    let removed = 0;
    for (const row of rows) {
      const request = store.get(row.date);
      request.onsuccess = () => {
        if (sameEntry(request.result, row)) {
          store.delete(row.date);
          removed++;
        }
      };
    }
    tx.oncomplete = () => resolve(removed);
    tx.onabort = () => reject(tx.error || new Error("Guest cleanup canceled."));
  });
}

async function transferLocal() {
  cloud.offer = false;
  const rows = await guestEntries();
  if (!rows.length) return;
  const dialog = $("transfer-dialog"), title = $("transfer-title");
  const body = $("transfer-body"), actions = $("transfer-actions");
  const key = "keep-guest-" + cloud.uid;
  function page(name, message) {
    title.textContent = name;
    body.textContent = message;
    actions.replaceChildren();
    if (!dialog.open) dialog.showModal();
    title.focus();
  }
  function button(label, click, style = "secondary") {
    const node = element("button", style, label);
    node.onclick = click;
    actions.append(node);
  }
  function decline() {
    localStorage.setItem(key, "yes");
    dialog.close();
  }
  let prompting = true;
  dialog.oncancel = event => {
    event.preventDefault();
    if (cloud.transferring) return;
    if (prompting) decline();
    else dialog.close();
  };
  requireTransferConnection();
  const occupied = new Set(entries.map(row => row.date));
  const count = rows.filter(row => !occupied.has(row.date) &&
    !deleted.some(item => item.date === row.date && equalContent(item, row))).length;
  const summary = count === 0 ? "No new entries" : count === 1 ? "1 new entry" : count + " new entries";
  page("Merge your guest entries?", summary + " will be added to " + auth.currentUser.email + ".");
  button("Merge entries", async () => {
    prompting = false;
    const totals = { added: 0, archived: 0, duplicate: 0 };
    cloud.transferring = true;
    renderSync();
    try {
      for (let i = 0; i < rows.length; i += 25) {
        page("Merging entries", i + " of " + rows.length + " processed. Keep this window open.");
        const results = await mergeGroup(rows.slice(i, i + 25));
        for (const result of results) totals[result.kind]++;
      }
      await guestEntries();
      const recap = [totals.added + " added", totals.duplicate + (totals.duplicate === 1 ? " duplicate removed" : " duplicates removed"),
        totals.archived + " moved to Recently Deleted"].filter(line => !line.startsWith("0 ")).join(" · ");
      feedback("transfer-result", recap);
      page("Merge complete", recap);
      button("Done", () => dialog.close(), "primary");
      if (totals.archived) button("View Recently Deleted", () => {
        dialog.close();
        showTab("settings");
        $("trash").open = true;
        $("trash").querySelector("summary").focus();
        $("trash").scrollIntoView({ block: "start" });
      });
    } catch (error) {
      page("Merge incomplete", accountError(error) + " Unverified entries remain on this device.");
      button("Retry", () => { dialog.close(); $("transfer").click(); }, "primary");
      button("Close", () => dialog.close());
      await guestEntries().catch(() => {});
    } finally {
      cloud.transferring = false;
      renderSync();
    }
  }, "primary");
  button("Keep separate", decline);
}
