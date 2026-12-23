// Generated release version: use release.py before every public deployment.
const VERSION = "2.1.0";
const SCOPE = self.registration.scope;
const CACHE_PREFIX = "day-rating-release:" + SCOPE + ":";
const CACHE = CACHE_PREFIX + VERSION;
const FILES = ["index.html", "style.css", "app.js", "updates.js", "manifest.json",
  "accounts.js", "cloud.js", "transfer.js", "firebase-config.js", "firebase-app-compat.js",
  "firebase-auth-compat.js", "firebase-firestore-compat.js",
  "icon-180.png", "icon-192.png", "icon-512.png"];
const VERSIONED = new Set(["style.css", "app.js", "updates.js"]);
const urlFor = (name, versioned = false) => {
  const url = new URL(name, SCOPE);
  if (versioned) url.searchParams.set("v", VERSION);
  return url.href;
};
const cacheKey = name => urlFor(name, VERSIONED.has(name));
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");

async function downloadRelease() {
  // Precache only a complete, verified release. A failed install leaves the old worker active.
  const releaseURL = new URL("version.json", SCOPE);
  releaseURL.searchParams.set("v", VERSION);
  const manifestResponse = await fetch(releaseURL, { cache: "no-store" });
  if (!manifestResponse.ok) throw new Error("Release information unavailable");
  const release = await manifestResponse.json();
  if (release.version !== VERSION) throw new Error("Release has not finished publishing");
  const cache = await caches.open(CACHE);
  try {
    for (const name of FILES) {
      const response = await fetch(urlFor(name, true), { cache: "reload" });
      if (!response.ok) throw new Error("Could not fetch " + name);
      const digest = hex(await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer()));
      if (digest !== release.sha256?.[name]) throw new Error("Release file mismatch: " + name);
      await cache.put(cacheKey(name), response);
    }
  } catch (error) {
    // Only remove this incomplete app-file cache, never the journal's IndexedDB.
    await caches.delete(CACHE);
    throw error;
  }
}

self.addEventListener("install", event => {
  // Do not skip waiting automatically; users can choose when to restart.
  event.waitUntil(downloadRelease());
});

self.addEventListener("message", event => {
  if (event.data?.type === "SKIP_WAITING") event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    // Remove only old release caches belonging to this exact app scope.
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  const root = new URL(SCOPE);
  if (url.origin !== root.origin) return;
  const isHome = event.request.mode === "navigate" &&
    (url.pathname === root.pathname || url.pathname === new URL("index.html", SCOPE).pathname);
  const key = isHome ? cacheKey("index.html") : event.request.url;
  if (!isHome && !FILES.some(name => cacheKey(name) === key)) return;
  // Serve a single release consistently, also when offline. version.json is
  // intentionally never intercepted so update checks always reach the network.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return (await cache.match(key)) || fetch(event.request);
  })());
});
