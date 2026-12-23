"use strict";

// Guest entries live in IndexedDB, separate from Firestore's offline account cache.
async function guestEntries() {
  const rows = (await loadLocal()).filter(row => !row.deletedAt);
  $("guest-count").textContent = rows.length;
  $("transfer").hidden = !rows.length;
  return rows;
}

function requireTransferConnection() {
  if (!cloud.ready || cloud.closed || !cloud.online || !navigator.onLine ||
      cloud.pending || cloud.queued || cloud.writing || auth.currentUser?.uid !== cloud.uid) {
    throw new Error("Reconnect and wait until your account is synced, then try again.");
  }
}

async function accountRows() {
  requireTransferConnection();
  const snapshot = await cloud.collection.get({ source: "server" });
  if (snapshot.metadata.hasPendingWrites) throw new Error("Wait for your changes to sync before retrying.");
  return new Map(cloudRows(snapshot).map(row => [row.date, row]));
}

function compareEntries(local, account) {
  const fresh = [], matching = [], conflicts = [];
  for (const row of local) {
    const current = account.get(row.date);
    if (!current) fresh.push(row);
    else if (sameEntry(current, row)) matching.push(row);
    else conflicts.push(row);
  }
  return { fresh, matching, conflicts };
}

async function copyGroup(group, account) {
  requireTransferConnection();
  await cloud.store.runTransaction(async tx => {
    const docs = await Promise.all(group.map(row => tx.get(cloud.collection.doc(row.date))));
    docs.forEach((doc, i) => {
      const row = group[i], previous = account.get(row.date);
      const current = doc.data();
      if (sameEntry(current, row)) return;
      if (doc.exists !== Boolean(previous) || (previous && (current.rating !== previous.rating ||
          current.notes !== previous.notes || (current.deletedAt?.toMillis() || null) !== previous.deletedAt))) {
        throw new Error("The account entry for " + row.date + " changed. Review the latest version before retrying.");
      }
      tx.set(doc.ref, cloudData(row));
    });
  });
}

// Active query results may lag a transaction. Recheck uncertain dates directly.
// For cleanup, require fresh server reads of every candidate before deleting anything.
async function unmatchedEntries(rows, cleanup = false) {
  const account = cleanup ? null : await accountRows();
  const check = cleanup ? rows : rows.filter(row => !sameEntry(account.get(row.date), row));
  const missing = [];
  for (let offset = 0; offset < check.length; offset += 25) {
    requireTransferConnection();
    const group = check.slice(offset, offset + 25);
    const docs = await cloud.store.runTransaction(tx =>
      Promise.all(group.map(row => tx.get(cloud.collection.doc(row.date)))));
    docs.forEach((doc, i) => {
      if (!sameEntry(doc.data(), group[i])) missing.push(group[i].date);
    });
  }
  requireTransferConnection();
  return missing;
}

async function removeGuestCopies(rows) {
  const changed = await unmatchedEntries(rows, true);
  if (changed.length) throw new Error("Your account changed. Review the matching dates again.");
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

function transferStats(items) {
  const list = element("dl", "stats");
  for (const [label, count] of items) {
    const item = element("div");
    item.append(element("dt", "", label), element("dd", "", count));
    list.append(item);
  }
  return list;
}

function conflictChoice(row, current) {
  const field = element("fieldset");
  field.append(element("legend", "", formatDate(row.date)));
  for (const [title, entry, value] of [["Keep account", current, "account"], ["Use guest", row, "guest"]]) {
    const label = element("label");
    const radio = element("input");
    radio.type = "radio";
    radio.name = row.date;
    radio.value = value;
    radio.checked = value === "account";
    const score = formatRating(entry.rating) + " / " + ratingScale;
    label.append(radio, element("strong", "", " " + title + " · " + score),
      element("p", "", (entry.deletedAt ? "Recently deleted · " : "") + (entry.notes || "No notes")));
    field.append(label);
  }
  return field;
}

async function transferLocal() {
  const dialog = $("transfer-dialog"), body = $("transfer-body"), actions = $("transfer-actions");
  let working = false;
  const close = () => dialog.close();
  const history = () => { close(); showTab("history"); };
  function page(title, ...content) {
    body.onchange = null;
    $("transfer-title").textContent = title;
    body.replaceChildren(...content.map(item => typeof item === "string" ? element("p", "", item) : item));
    actions.replaceChildren();
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    $("transfer-title").focus();
  }
  function button(text, click, style = "secondary") {
    const action = element("button", style, text);
    action.onclick = click;
    actions.append(action);
  }
  function result(text, error = false) {
    feedback("transfer-result", text, error);
  }
  function incomplete(message, dates = []) {
    const details = element("details");
    details.append(element("summary", "", "View dates to check"), element("p", "", dates.join(", ")));
    result(message + " All guest copies kept.", true);
    page("Transfer incomplete", message, "All guest copies are still here. Retry to review outstanding dates. Entries that already match won’t be uploaded again.", ...(dates.length ? [details] : []));
    button("Retry transfer", review, "primary");
    button("View journal", history);
    button("Close", close);
  }
  async function run(task) {
    if (working) return;
    working = true;
    cloud.transferring = true;
    renderSync();
    try { await task(); }
    catch (error) { incomplete(accountError(error)); }
    finally {
      working = false;
      cloud.transferring = false;
      renderSync();
    }
  }
  function cleanup(rows) {
    page("Remove guest copies?", "Remove " + rows.length + (rows.length === 1 ? " matching copy" : " matching copies") + " from this browser’s guest journal? They will no longer appear when you sign out. Your account entries and offline account copy won’t change.",
      "Different or unmatched guest entries stay on this device.");
    button("Keep guest copies", close, "primary");
    button("Remove matching copies", () => run(async () => {
      page("Checking copies", "Verifying each date before removing guest copies…");
      let removed;
      try { removed = await removeGuestCopies(rows); }
      catch (error) {
        page("No copies removed", accountError(error));
        button("Review guest entries", review, "primary");
        button("Close", close);
        return;
      }
      const message = removed + (removed === 1 ? " guest copy" : " guest copies") + " removed. Your account journal is unchanged.";
      result(message);
      page("Cleanup complete", message);
      button("View journal", history, "primary");
      button("Close", close);
      await guestEntries();
    }), "danger");
  }
  async function copy(selection, chosen, replacements) {
    const { fresh, matching, conflicts, account } = selection;
    const expected = matching.concat(chosen);
    const kept = conflicts.length - replacements;
    if (chosen.length) {
      const progress = element("progress");
      progress.max = chosen.length;
      progress.value = 0;
      progress.setAttribute("aria-label", "Entries transferred");
      const count = element("p");
      count.setAttribute("role", "status");
      page("Transferring your journal", progress, count, "Keep Day Rating open until verification finishes.");
      for (let offset = 0; offset < chosen.length; offset += 100) {
        count.textContent = offset + " of " + chosen.length + " transferred";
        const group = chosen.slice(offset, offset + 100);
        await copyGroup(group, account);
        progress.value += group.length;
      }
    }
    if (expected.length) {
      page("Verifying entries", "Checking the ratings and notes saved in your account...");
      const missing = await unmatchedEntries(expected);
      if (missing.length) {
        incomplete((expected.length - missing.length) + " of " + expected.length + " entries confirmed in your account.", missing);
        return;
      }
    }
    const message = chosen.length
      ? expected.length + (expected.length === 1 ? " entry confirmed" : " entries confirmed") + " in your account."
      : "Your account entries are unchanged.";
    const copies = kept ? " You kept the account version for " + kept + (kept === 1 ? " date." : " dates.") : "";
    result(message + copies + " All guest copies kept.");
    page(chosen.length ? "Transfer complete" : "Account versions kept", message + copies,
      transferStats([["New entries added", fresh.length], ["Already matched", matching.length],
        ["Account entries replaced", replacements], ["Account versions kept", kept]]),
      "Your guest copies are still on this device. To see your account journal elsewhere, sign in with the same Google account.");
    button("View journal", history, "primary");
    button("Manage guest entries", review);
  }
  function choose(selection) {
    const { fresh, conflicts, account } = selection;
    page("Review your transfer", fresh.length + (fresh.length === 1 ? " new date" : " new dates") +
      " will be added to " + auth.currentUser.email + ". Matching entries will be skipped.");
    if (conflicts.length) {
      body.append(element("p", "", "Choose the version to keep for each date. Using the guest entry replaces the account version, even if it was deleted."));
      for (const row of conflicts) body.append(conflictChoice(row, account.get(row.date)));
    }
    function update() {
      const replace = new Set([...body.querySelectorAll("input[value=guest]:checked")].map(input => input.name));
      const chosen = fresh.concat(conflicts.filter(row => replace.has(row.date)));
      actions.replaceChildren();
      const label = chosen.length ? "Transfer " + chosen.length + (chosen.length === 1 ? " entry" : " entries") : "Keep account versions";
      button(label, () => run(() => copy(selection, chosen, replace.size)), "primary");
      button("Back", review);
      button("Cancel", close);
    }
    body.onchange = update;
    update();
  }
  function review() {
    return run(async () => {
      page("Checking your journals", "Comparing guest entries with " + auth.currentUser.email + "...");
      const local = await guestEntries();
      const account = await accountRows();
      const { fresh, matching, conflicts } = compareEntries(local, account);
      const summary = transferStats([["New dates", fresh.length], ["Already in your account", matching.length],
        ["Different entries on the same date", conflicts.length]]);
      const hasWork = fresh.length || conflicts.length;
      page(hasWork ? "Bring your journal with you" : "Already in your account",
        local.length + " guest " + (local.length === 1 ? "entry" : "entries") + " on this device. " +
        (hasWork ? "Choose what to copy to " : "All match ") + auth.currentUser.email + ".", summary,
        "Your guest copies stay separate on this device unless you choose to remove them.");
      if (hasWork) button("Review and transfer", () => choose({ fresh, matching, conflicts, account }), "primary");
      if (matching.length) button("Manage " + matching.length + (matching.length === 1 ? " matching copy" : " matching copies"), () => cleanup(matching));
      button(hasWork ? "Maybe later" : "Done", close);
    });
  }
  dialog.oncancel = event => { if (working) event.preventDefault(); };
  dialog.onclose = () => {
    if (dialog.open) return;
    body.onchange = null;
    body.replaceChildren();
    actions.replaceChildren();
  };
  await review();
}
