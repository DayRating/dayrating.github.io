// Controls app-code updates only. The journal database is never opened here.
(() => {
  "use strict";
  const VERSION = document.querySelector('meta[name="app-version"]').content;
  const $ = id => document.getElementById(id);
  const checkButton = $("check-updates");
  const restartButton = $("restart-update");
  const banner = $("update-banner");
  const status = $("update-status");
  const host = location.hostname;
  const development = host === "localhost" || host === "127.0.0.1" ||
    host.endsWith(".app.github.dev") || host.endsWith(".github.dev");
  let registration = null;
  let latest = VERSION;
  let checking = false;
  let lastChecked = 0;
  let restarting = false;
  let reloadTimer;
  let readyWorker = null;
  const seenWorkers = new WeakSet();

  $("app-version").textContent = VERSION;

  function newer(a, b) {
    const aa = a.split(".").map(Number), bb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) {
      if (aa[i] !== bb[i]) return aa[i] > bb[i];
    }
    return false;
  }
  function notice(message, { update = false, ready = false } = {}) {
    status.textContent = message;
    banner.hidden = !update;
    $("update-banner-text").textContent = ready ? "App update ready" : "New app version available";
    restartButton.hidden = !ready;
  }
  function ready(worker) {
    if (!worker) return;
    readyWorker = worker;
    notice(newer(latest, VERSION)
      ? "Version " + latest + " is ready. Restart to apply it."
      : "An app update is ready. Restart to finish installing it.",
      { update: true, ready: true });
  }
  function watch(worker) {
    if (!worker || seenWorkers.has(worker)) return;
    seenWorkers.add(worker);
    const onState = () => {
      if (worker.state === "installed" && navigator.serviceWorker.controller) {
        // A new worker only enters this state after caching all release files.
        ready(worker);
      } else if (worker.state === "redundant" && newer(latest, VERSION) && !registration?.waiting) {
        notice("The new release isn't ready to download yet. Try again shortly.", { update: true });
      }
    };
    worker.addEventListener("statechange", onState);
    onState();
  }

  async function checkUpdates(manual = false) {
    if (development || !registration || checking || restarting) return;
    if (!manual && Date.now() - lastChecked < 60000) return;
    checking = true;
    lastChecked = Date.now();
    checkButton.disabled = true;
    if (manual) status.textContent = "Checking for updates…";
    try {
      // A unique query and no-store request avoid both the HTTP and app-shell caches.
      const url = new URL("version.json", location.href);
      url.searchParams.set("check", Date.now().toString());
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error("Release information unavailable");
      const release = await response.json();
      if (!/^\d+\.\d+\.\d+$/.test(release.version)) throw new Error("Invalid release version");
      latest = release.version;
      if (registration.waiting) {
        ready(registration.waiting);
        return;
      }
      if (newer(latest, VERSION)) notice("Version " + latest + " is available. Downloading release files…", { update: true });
      else notice("You're up to date.");

      // update() fetches sw.js even when our current page is cache-first.
      await registration.update();
      if (registration.waiting) ready(registration.waiting);
      else if (registration.installing) watch(registration.installing);
      else if (newer(latest, VERSION)) {
        notice("Version " + latest + " is publishing. Try checking again in a moment.", { update: true });
      }
    } catch (error) {
      if (registration.waiting) ready(registration.waiting);
      else notice("Could not check for updates. Connect to the internet and try again.",
        { update: newer(latest, VERSION) });
      console.warn("Update check:", error);
    } finally {
      checking = false;
      checkButton.disabled = false;
    }
  }

  $("view-update").addEventListener("click", () => {
    document.querySelector('[data-tab="settings"]').click();
    $("app-updates-card").querySelector("details").open = true;
    $("app-updates-card").scrollIntoView({ behavior: "smooth", block: "center" });
  });
  checkButton.addEventListener("click", () => checkUpdates(true));

  restartButton.addEventListener("click", () => {
    if (restarting) return;
    const worker = registration?.waiting || readyWorker;
    if (!worker || worker.state !== "installed") {
      notice("This update is no longer waiting. Check for updates again.");
      return;
    }
    if (!confirm("Restart to apply the update? Saved journal entries will stay. Any unsaved draft may be lost.")) return;
    restarting = true;
    restartButton.disabled = true;
    checkButton.disabled = true;
    status.textContent = "Applying update…";
    worker.postMessage({ type: "SKIP_WAITING" });
    reloadTimer = setTimeout(() => {
      // Reload only if this worker actually became active.
      if (registration.active === worker && worker.state === "activated") location.reload();
      else {
        restarting = false;
        restartButton.disabled = false;
        checkButton.disabled = false;
        status.textContent = "The update is taking longer than expected. Please try again.";
      }
    }, 12000);
  });

  async function start() {
    if (development) {
      // Do not let an old worker hide development changes served by port 8000.
      if ("serviceWorker" in navigator) {
        try {
          const existing = await navigator.serviceWorker.getRegistration("./");
          const appScope = new URL("./", location.href).href;
          if (existing && existing.scope === appScope) await existing.unregister();
        } catch (error) { console.warn("Preview setup:", error); }
      }
      notice("Development preview. Published app updates are checked on GitHub Pages.");
      checkButton.disabled = true;
      return;
    }
    if (!("serviceWorker" in navigator) || !window.isSecureContext) {
      notice("App updates require a browser with service worker support and HTTPS.");
      return;
    }
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (restarting) {
        clearTimeout(reloadTimer);
        location.reload();
      } else if (readyWorker) {
        // Another tab may have already activated the release. Avoid reloading a draft.
        notice("An update was applied in another window. Reopen the app after saving your draft.", { update: true });
      }
    });
    try {
      registration = await navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" });
      registration.addEventListener("updatefound", () => watch(registration.installing));
      watch(registration.installing);
      if (registration.waiting) ready(registration.waiting);
      checkButton.disabled = false;
      await checkUpdates();
    } catch (error) {
      notice("Offline and update setup is unavailable. Try reopening while connected.");
      console.warn("Service worker setup:", error);
    }
    document.addEventListener("visibilitychange", () => { if (!document.hidden) checkUpdates(); });
    window.addEventListener("online", () => { lastChecked = 0; checkUpdates(); });
    // Check periodically while the app is open. No system push notification is used.
    setInterval(() => { if (!document.hidden) checkUpdates(); }, 5 * 60 * 1000);
  }
  start();
})();
