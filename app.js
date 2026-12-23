"use strict";

// -------- 1. State and calendar helpers --------
const $ = id => document.getElementById(id);
const DB_NAME = "day-rating-journal";
const STORE = "entries";
let db;
let entries = [];
let period = 7;
let selectedDate = null;
let editingDate = null;
let activeTab = "today";
let displayedToday = null;

// The database always stores integer ratings from 0 to 100.
// This setting only changes the way the same values are presented.
const SCALE_KEY = "day-rating-display-scale";
let ratingScale = 100;
try {
  if (localStorage.getItem(SCALE_KEY) === "10") ratingScale = 10;
} catch (error) {
  console.warn("Rating preference unavailable:", error);
}

function formatRating(rating) {
  return ratingScale === 10 ? (Number(rating) / 10).toFixed(1) : String(rating);
}

function dateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return y + "-" + m + "-" + d;
}

function dateFromKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(0);
  date.setHours(12, 0, 0, 0);
  date.setFullYear(y, m - 1, d);
  return date;
}

function validDate(key) {
  return /^\d{4}-\d{2}-\d{2}$/.test(key) &&
    key >= "1900-01-01" && key <= dateKey() &&
    dateKey(dateFromKey(key)) === key;
}

function formatDate(key, short = false) {
  return dateFromKey(key).toLocaleDateString(undefined, short
    ? { month: "short", day: "numeric" }
    : { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

function startOfPeriod(days) {
  const date = new Date();
  date.setDate(date.getDate() - (days - 1));
  return dateKey(date);
}

function dayNumber(key) {
  const [y, m, d] = key.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
}

function average(items) {
  if (!items.length) return "—";
  const mean = items.reduce((sum, e) => sum + e.rating, 0) / items.length;
  return (ratingScale === 10 ? mean / 10 : mean).toFixed(1);
}
function feedback(id, message = "", error = false) {
  $(id).textContent = message;
  $(id).classList.toggle("error", error);
}
let confirmationTimer;
function toastMessage(message) {
  const toast = $("entry-toast");
  clearTimeout(confirmationTimer);
  $("entry-confirmation").textContent = message;
  toast.classList.add("visible");
  confirmationTimer = setTimeout(() => toast.classList.remove("visible"), 3000);
}
function saveNotice(action) {
  if (journal === localJournal) return toastMessage(action + " on this device");
  if (journal.failed) return;
  if (journal.queued) {
    journal.announceSync = true;
    toastMessage("Saved on this device · Will sync when connected");
  } else {
    toastMessage(action + " and synced");
  }
}
function showConfirmation(updated) {
  saveNotice(updated ? "Entry updated" : "Entry saved");
}
function sliderValue(input, output) {
  $(output).value = formatRating($(input).value);
  $(input).setAttribute("aria-valuetext", formatRating($(input).value) + " out of " + ratingScale);
  $(input).style.setProperty("--progress", $(input).value + "%");
}

// -------- 2. IndexedDB: persistent browser storage --------
// The database has one record per date, with date as its unique key.
// Transactions ensure changes are saved together, including date changes.
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: "date" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function loadLocal() {
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result.sort((a, b) => b.date.localeCompare(a.date)));
    request.onerror = () => reject(request.error);
  });
}

function writeLocal(records, deleteDate = null) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    if (deleteDate) store.delete(deleteDate);
    records.forEach(record => store.put(record));
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Transaction canceled"));
  });
}

const localJournal = { load: loadLocal, write: writeLocal };
let journal = localJournal;
let deleted = [];
const retention = 30 * 86400000;
function writeEntries(records, deleteDate = null) {
  return journal.write(records, deleteDate);
}
function displayJournal(rows, resetToday) {
  entries = rows.filter(row => !row.deletedAt);
  deleted = rows.filter(row => row.deletedAt && Date.now() - row.deletedAt < retention);
  renderToday(resetToday);
  renderHistory();
  renderDeleted();
}
async function refresh(resetToday = false) {
  const source = journal;
  const rows = await source.load();
  if (journal === source) displayJournal(rows, resetToday);
}
function entryPreview(row) {
  return element("p", "entry-preview", formatRating(row.rating) + "/" + ratingScale + "\n" + (row.notes || "No notes"));
}
function confirmSwap(current, row) {
  const dialog = $("swap-dialog");
  dialog.returnValue = "";
  $("swap-current").replaceChildren(entryPreview(current));
  $("swap-restore").replaceChildren(entryPreview(row));
  dialog.showModal();
  return new Promise(resolve => {
    dialog.onclose = () => resolve(dialog.returnValue === "restore");
  });
}
function renderDeleted() {
  $("trash-count").textContent = deleted.length;
  deleted.sort((a, b) => b.deletedAt - a.deletedAt);
  const list = $("trash-list");
  list.replaceChildren();
  if (!deleted.length) list.append(element("p", "muted", "No recently deleted entries."));
  for (const row of deleted) {
    const item = element("div", "actions");
    const restore = element("button", "secondary", "Restore");
    const remove = element("button", "danger", "Delete forever");
    const days = Math.ceil((row.deletedAt + retention - Date.now()) / 86400000);
    const source = row.source === "guest" ? " · Guest entry" : "";
    item.append(element("strong", "", formatDate(row.date) + source), entryPreview(row),
      element("span", "muted", days + (days === 1 ? " day left" : " days left")), restore, remove);
    list.append(item);
    async function change(permanent) {
      if (permanent && !confirm("Permanently delete this entry?")) return;
      try {
        restore.disabled = remove.disabled = true;
        feedback("trash-message");
        const current = entries.find(entry => entry.date === row.date);
        if (!permanent && current && !await confirmSwap(current, row)) return;
        if (cloud && (row.archiveId || cloud.online)) await cloud.changeDeleted(row, permanent, current);
        else await writeEntries(permanent ? [] : [{ ...row, deletedAt: null }], permanent ? row.date : null);
        await refresh(row.date === dateKey());
        saveNotice(permanent ? "Entry deleted" : "Entry restored");
      } catch (error) {
        feedback("trash-message", error.message, true);
      } finally {
        restore.disabled = remove.disabled = false;
      }
    }
    restore.onclick = () => change(false);
    remove.onclick = () => change(true);
  }
}
function confirmReuse(date) {
  return !deleted.some(row => !row.archiveId && row.date === date) ||
    confirm("This date has a recently deleted entry. Replace it permanently?");
}

function renderToday(reset = false) {
  const key = dateKey();
  $("header-date").textContent = formatDate(key, true);
  $("today-date").textContent = formatDate(key);
  const entry = entries.find(e => e.date === key);
  if (reset || displayedToday !== key) {
    $("today-rating").value = entry?.rating ?? 50;
    $("today-notes").value = entry?.notes ?? "";
    sliderValue("today-rating", "today-value");
    displayedToday = key;
  }
  $("today-status").textContent = entry ? "Logged today" : "Not logged yet";
  $("today-status").classList.toggle("saved", Boolean(entry));
  $("today-save").textContent = entry ? "Update entry" : "Save entry";
  $("today-average").textContent = average(entries.filter(e => e.date >= startOfPeriod(7) && e.date <= key));
  $("today-total").textContent = entries.length;
}

// -------- 3. Today tab --------
$("today-rating").addEventListener("input", () => sliderValue("today-rating", "today-value"));
$("editor-rating").addEventListener("input", () => sliderValue("editor-rating", "editor-value"));

$("today-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!db) return;
  if (displayedToday !== dateKey()) {
    renderToday(true);
    feedback("today-message", "The date changed. Please enter your new day's rating.");
    return;
  }
  $("today-save").disabled = true;
  const updated = entries.some(entry => entry.date === displayedToday);
  if (!updated && !confirmReuse(displayedToday)) {
    $("today-save").disabled = false;
    return;
  }
  try {
    await writeEntries([{
      date: displayedToday,
      rating: Number($("today-rating").value),
      notes: $("today-notes").value
    }]);
    await refresh(true);
    feedback("today-message");
    showConfirmation(updated);
  } catch (error) {
    feedback("today-message", "Unable to save. " + error.message, true);
  } finally {
    $("today-save").disabled = false;
  }
});

// -------- 4. Navigation and historical entry list --------
function showTab(tab) {
  activeTab = tab;
  document.querySelectorAll(".page").forEach(page => page.hidden = page.id !== tab);
  document.querySelectorAll(".tab").forEach(button => {
    const active = button.dataset.tab === tab;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  if (tab === "history") renderHistory();
  if (tab === "today" && displayedToday !== dateKey()) renderToday(true);
  window.scrollTo(0, 0);
}
document.querySelectorAll(".tab").forEach(button =>
  button.addEventListener("click", () => showTab(button.dataset.tab))
);

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}
function renderHistory() {
  $("entry-count").textContent = entries.length + (entries.length === 1 ? " entry" : " entries");
  const list = $("entries");
  list.replaceChildren();
  if (!entries.length) {
    list.append(element("p", "empty card", "No entries yet. Log your first day to start seeing your history."));
  } else {
    entries.forEach(entry => {
      const row = element("button", "entry");
      row.type = "button";
      const content = element("div", "entry-content");
      content.append(element("strong", "", formatDate(entry.date)));
      if (entry.notes) content.append(element("p", "", entry.notes));
      row.append(element("span", "entry-score", formatRating(entry.rating)), content, element("span", "entry-chevron", "›"));
      row.addEventListener("click", () => openEditor(entry));
      list.append(row);
    });
  }
  if (activeTab === "history") renderChart();
}

// -------- 5. Interactive rating chart --------
// SVG is drawn from the actual dates and ratings, not external libraries.
const svgNS = "http://www.w3.org/2000/svg";
function svgElement(tag, attrs, content) {
  const node = document.createElementNS(svgNS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (content !== undefined) node.textContent = content;
  return node;
}
function renderChart() {
  const custom = period === "custom";
  const today = dateKey();
  $("range-start").max = $("range-end").max = today;
  const end = custom ? $("range-end").value : today;
  const start = custom ? $("range-start").value : startOfPeriod(period);
  const chart = $("chart");
  chart.replaceChildren();
  if (custom && (!validDate(start) || !validDate(end) || start > end)) {
    $("chart-dates").textContent = "";
    $("chart-selected").hidden = true;
    $("chart-summary").textContent = "";
    const message = !start || !end ? "Choose a start and end date."
      : !validDate(start) || !validDate(end) ? "Choose dates between Jan 1, 1900 and today."
      : "Start date must be on or before end date.";
    const error = element("p", "empty", message);
    error.setAttribute("role", "alert");
    chart.append(error);
    return;
  }
  const span = dayNumber(end) - dayNumber(start);
  const points = entries.filter(e => e.date >= start && e.date <= end).sort((a, b) => a.date.localeCompare(b.date));
  $("chart-dates").textContent = custom ? "" : formatDate(start, true) + " – " + formatDate(end, true);
  $("chart-summary").textContent = points.length ? "Average " + average(points) + " / " + ratingScale + " · " + points.length + (points.length === 1 ? " day logged" : " days logged") : "";
  if (!points.length) {
    $("chart-selected").hidden = true;
    chart.append(element("p", "empty", "No ratings in this period."));
    return;
  }
  if (!points.some(e => e.date === selectedDate)) selectedDate = null;
  const width = Math.max(270, Math.round(chart.clientWidth));
  const height = width > 480 ? 255 : 215;
  const left = ratingScale === 10 ? 40 : 32, right = 14, top = 15, bottom = height - 28;
  const X = date => left + (span ? (dayNumber(date) - dayNumber(start)) / span : 0.5) * (width - left - right);
  const Y = rating => bottom - rating / 100 * (bottom - top);
  const svg = svgElement("svg", { viewBox: "0 0 " + width + " " + height, role: "group", "aria-label": "Rating chart. Tap a point or use keyboard to select an entry." });
  [0, 25, 50, 75, 100].forEach(value => {
    svg.append(svgElement("line", { x1: left, x2: width - right, y1: Y(value), y2: Y(value), class: "gridline" }));
    svg.append(svgElement("text", { x: left - 8, y: Y(value) + 4, "text-anchor": "end", class: "axis-label" }, formatRating(value)));
  });
  // Keep labels sparse and position them according to calendar dates.
  const tickCount = Math.min(span + 1, width < 340 || span > 365 ? 3 : 4);
  for (let i = 0; i < tickCount; i++) {
    const tickDate = dateFromKey(start);
    if (span) tickDate.setDate(tickDate.getDate() + Math.round(span * i / (tickCount - 1)));
    const key = dateKey(tickDate);
    svg.append(svgElement("text", {
      x: X(key), y: height - 6, class: "axis-label",
      "text-anchor": !span ? "middle" : i === 0 ? "start" : i === tickCount - 1 ? "end" : "middle"
    }, span > 365 ? tickDate.toLocaleDateString(undefined, { month: "short", year: "2-digit" }) : formatDate(key, true)));
  }
  if (points.length > 1) svg.append(svgElement("polyline", {
    points: points.map(e => X(e.date) + "," + Y(e.rating)).join(" "), class: "trend-line"
  }));
  const selected = points.find(e => e.date === selectedDate);
  const selectionLine = svgElement("line", { y1: top, y2: bottom, class: "selection-line", visibility: selected ? "visible" : "hidden", x1: selected ? X(selected.date) : 0, x2: selected ? X(selected.date) : 0 });
  svg.append(selectionLine);
  const circles = new Map();
  const pointRadius = points.length > 80 ? 2 : points.length > 30 ? 3 : 4.5;
  // Select without destroying the focused SVG point, so keyboard navigation works.
  function select(entry) {
    selectedDate = entry.date;
    circles.forEach((circle, date) => {
      circle.setAttribute("class", date === selectedDate ? "selected-point" : "point");
      circle.setAttribute("r", date === selectedDate ? Math.max(6, pointRadius + 2) : pointRadius);
      circle.setAttribute("aria-pressed", String(date === selectedDate));
    });
    selectionLine.setAttribute("x1", X(entry.date));
    selectionLine.setAttribute("x2", X(entry.date));
    selectionLine.setAttribute("visibility", "visible");
    showSelection(entry);
  }
  points.forEach(entry => {
    const active = entry.date === selectedDate;
    const dot = svgElement("circle", { cx: X(entry.date), cy: Y(entry.rating), r: active ? Math.max(6, pointRadius + 2) : pointRadius, class: active ? "selected-point" : "point", tabindex: "0", role: "button", "aria-label": formatDate(entry.date) + ", rating " + formatRating(entry.rating) + " out of " + ratingScale, "aria-pressed": String(active) });
    circles.set(entry.date, dot);
    dot.append(svgElement("title", {}, formatDate(entry.date) + ": " + formatRating(entry.rating) + " / " + ratingScale));
    dot.addEventListener("click", event => { event.stopPropagation(); select(entry); });
    dot.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(entry); }
    });
    svg.append(dot);
  });
  // A tap anywhere in the chart chooses the closest recorded date.
  svg.addEventListener("click", event => {
    const rect = svg.getBoundingClientRect();
    const clickX = (event.clientX - rect.left) * width / rect.width;
    const closest = points.reduce((best, e) => Math.abs(X(e.date) - clickX) < Math.abs(X(best.date) - clickX) ? e : best);
    select(closest);
  });
  chart.append(svg);
  showSelection(selected);
}

function showSelection(entry) {
  $("chart-selected").hidden = !entry;
  if (entry) {
    $("selected-rating").textContent = formatRating(entry.rating) + " / " + ratingScale;
    $("selected-date").textContent = formatDate(entry.date);
  }
}

document.querySelectorAll("[data-period]").forEach(button => button.addEventListener("click", () => {
  const custom = button.dataset.period === "custom";
  if (custom && period !== "custom" && !$("range-start").value && !$("range-end").value) {
    $("range-start").value = startOfPeriod(period);
    $("range-end").value = dateKey();
  }
  period = custom ? "custom" : Number(button.dataset.period);
  $("custom-range").hidden = !custom;
  selectedDate = null;
  document.querySelectorAll("[data-period]").forEach(other => {
    const active = other === button;
    other.classList.toggle("active", active);
    other.setAttribute("aria-pressed", String(active));
  });
  renderChart();
}));
$("custom-range").addEventListener("input", () => {
  selectedDate = null;
  renderChart();
});
$("edit-selected").addEventListener("click", () => {
  const entry = entries.find(e => e.date === selectedDate);
  if (entry) openEditor(entry);
});
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (activeTab === "history") renderChart(); }, 100);
});

// -------- 6. Add, edit, and delete entries --------
function openEditor(entry = null) {
  editingDate = entry?.date ?? null;
  $("editor-title").textContent = entry ? "Edit entry" : "Add entry";
  $("editor-date").max = dateKey();
  $("editor-date").min = "1900-01-01";
  $("editor-date").value = entry?.date ?? dateKey();
  $("editor-rating").value = entry?.rating ?? 50;
  $("editor-notes").value = entry?.notes ?? "";
  $("delete-entry").hidden = !entry;
  feedback("editor-message");
  sliderValue("editor-rating", "editor-value");
  $("editor").showModal();
}
$("add-entry").addEventListener("click", () => openEditor());
$("close-editor").addEventListener("click", () => $("editor").close());
$("editor-form").addEventListener("submit", async event => {
  event.preventDefault();
  const date = $("editor-date").value;
  if (!validDate(date)) return feedback("editor-message", "Choose a valid date no later than today.", true);
  if (date !== editingDate && entries.some(e => e.date === date)) {
    return feedback("editor-message", "An entry already exists for this date. Edit it from History instead.", true);
  }
  if (!confirmReuse(date)) return;
  $("editor-save").disabled = true;
  const updated = editingDate !== null;
  try {
    const oldDate = editingDate !== date ? editingDate : null;
    await writeEntries([{ date, rating: Number($("editor-rating").value), notes: $("editor-notes").value }], oldDate);
    await refresh(date === dateKey() || oldDate === dateKey());
    $("editor").close();
    showConfirmation(updated);
  } catch (error) {
    feedback("editor-message", "Unable to save. " + error.message, true);
  } finally {
    $("editor-save").disabled = false;
  }
});
$("delete-entry").addEventListener("click", async () => {
  if (!editingDate || !confirm("Move the entry for " + formatDate(editingDate) + " to Recently Deleted for 30 days?")) return;
  const deletingDate = editingDate;
  $("delete-entry").disabled = true;
  try {
    const row = entries.find(entry => entry.date === deletingDate);
    if (!row) throw new Error("Entry no longer available.");
    await writeEntries([{ ...row, deletedAt: Date.now() }]);
    await refresh(deletingDate === dateKey());
    $("editor").close();
    saveNotice("Entry moved to Recently Deleted");
  } catch (error) {
    feedback("editor-message", "Unable to delete. " + error.message, true);
  } finally {
    $("delete-entry").disabled = false;
  }
});

// -------- 7. CSV export and import --------
function csvField(value) {
  return '"' + String(value ?? "").replaceAll('"', '""') + '"';
}
function createCSV(items) {
  return ["Date,Rating,Notes", ...[...items].sort((a, b) => a.date.localeCompare(b.date)).map(e =>
    [e.date, e.rating, csvField(e.notes)].join(",")
  )].join("\r\n") + "\r\n";
}
function parseCSV(text) {
  // Support quoted commas, escaped quotes, CRLF, multiline notes, and BOM.
  const rows = [];
  let row = [], field = "", quoted = false, closed = false;
  text = text.replace(/^\uFEFF/, "");
  function nextField() { row.push(field); field = ""; closed = false; }
  function nextRow() { nextField(); if (row.some(v => v !== "")) rows.push(row); row = []; }
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closed = true; }
      } else field += char;
    } else if (char === ",") nextField();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      nextRow();
    } else if (char === '"' && field === "" && !closed) quoted = true;
    else if (closed || char === '"') throw new Error("Invalid CSV quoting.");
    else field += char;
  }
  if (quoted) throw new Error("A quoted field was not closed.");
  if (field || row.length || closed) nextRow();
  return rows;
}
function validateImport(text, existing) {
  const [header, ...rows] = parseCSV(text);
  if (!header || !rows.length) throw new Error("The CSV has no entries.");
  const columns = header.map(value => value.trim().toLowerCase());
  const dateIndex = columns.indexOf("date");
  const ratingIndex = columns.indexOf("rating");
  const notesIndex = columns.indexOf("notes");
  if (dateIndex < 0 || ratingIndex < 0) throw new Error("The CSV must have Date and Rating columns.");
  const seen = new Set();
  const previous = new Map(existing.map(e => [e.date, e]));
  return rows.map((row, i) => {
    const date = (row[dateIndex] ?? "").trim();
    const ratingText = (row[ratingIndex] ?? "").trim();
    const rating = Number(ratingText);
    if (row.length !== header.length || !validDate(date) || !ratingText ||
        !Number.isInteger(rating) || rating < 0 || rating > 100) {
      throw new Error("Invalid CSV entry " + (i + 1) + ". Use YYYY-MM-DD and a whole-number rating from 0 to 100.");
    }
    if (seen.has(date)) throw new Error("The CSV contains multiple entries for " + date + ".");
    seen.add(date);
    return { date, rating, notes: notesIndex >= 0 ? row[notesIndex] : previous.get(date)?.notes ?? "" };
  });
}
$("export-csv").addEventListener("click", () => {
  const blob = new Blob(["\uFEFF", createCSV(entries)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "day-rating-" + dateKey() + ".csv";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  feedback("settings-message", "CSV export ready.");
});
$("import-csv").addEventListener("click", () => $("csv-file").click());
$("csv-file").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file) return;
  $("import-csv").disabled = true;
  try {
    const records = validateImport(await file.text(), entries);
    const existing = new Set(entries.map(e => e.date));
    const updates = records.filter(e => existing.has(e.date)).length;
    const additions = records.length - updates;
    const replaces = records.filter(e => deleted.some(row => !row.archiveId && row.date === e.date)).length;
    if (!confirm("Import " + additions + " new entries and update " + updates + " existing entries by date?" +
      (replaces ? " This permanently replaces " + replaces + " recently deleted entries." : ""))) {
      feedback("settings-message", "Import canceled.");
      return;
    }
    await journal.write(records, null, true);
    await refresh(records.some(e => e.date === dateKey()));
    feedback("settings-message", "Imported " + additions + " new and " + updates + " updated entries.");
  } catch (error) {
    feedback("settings-message", "Import failed: " + error.message, true);
  } finally {
    $("csv-file").value = "";
    $("import-csv").disabled = false;
  }
});

// -------- 8. Rating-scale preference and startup --------
function applyRatingScale() {
  $("rating-scale").value = String(ratingScale);
  document.querySelectorAll("[data-rating-max]").forEach(node => {
    node.textContent = "/ " + ratingScale;
  });
  sliderValue("today-rating", "today-value");
  sliderValue("editor-rating", "editor-value");
  if (db) {
    // Keep any unsaved draft. Only its presentation needs to change.
    renderToday(false);
    renderHistory();
    renderDeleted();
  }
}

$("rating-scale").addEventListener("change", () => {
  ratingScale = $("rating-scale").value === "10" ? 10 : 100;
  applyRatingScale();
  try {
    localStorage.setItem(SCALE_KEY, String(ratingScale));
    feedback("rating-scale-message");
  } catch (error) {
    feedback("rating-scale-message", "Preference changed for this session, but could not be saved.", true);
  }
});

async function init() {
  applyRatingScale();
  try {
    db = await openDatabase();
    await startAccounts();
  } catch (error) {
    feedback("today-message", "Browser storage could not be opened. Entries cannot be saved.", true);
    feedback("settings-message", "Browser storage is unavailable.", true);
    console.error(error);
  }
  // Service worker registration and updates are now managed in updates.js.
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && db && displayedToday !== dateKey()) {
    renderToday(true);
    renderHistory();
  }
});
init();
