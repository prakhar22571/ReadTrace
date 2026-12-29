import { DEFAULT_SERVER_BASE_URL, STORAGE_KEYS } from "../lib/config";

// Content scripts inject the pixel/link rewrite synchronously inside Gmail's
// send-button click handler, and decide a new compose window's initial
// tracking state while Gmail is still rendering it, so there's no time to
// await chrome.storage at either point. We keep a warm, synchronously-readable
// cache instead and refresh it in the background.
let cachedBaseUrl = DEFAULT_SERVER_BASE_URL;
let cachedTrackingDefault = true;

function readBaseUrl(value: unknown): string {
  // An empty stored value means "unset", which everywhere else resolves to the
  // default. This used to keep the previous URL instead, so clearing the field
  // in Settings left content scripts writing links to the old server while the
  // background worker had already fallen back to the default.
  return typeof value === "string" && value.trim().length > 0
    ? value.trim().replace(/\/+$/, "")
    : DEFAULT_SERVER_BASE_URL;
}

void chrome.storage.sync
  .get([STORAGE_KEYS.serverBaseUrl, STORAGE_KEYS.trackingEnabledByDefault])
  .then((data) => {
    cachedBaseUrl = readBaseUrl(data[STORAGE_KEYS.serverBaseUrl]);
    const trackingDefault = data[STORAGE_KEYS.trackingEnabledByDefault];
    if (typeof trackingDefault === "boolean") cachedTrackingDefault = trackingDefault;
  });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync") return;

  if (STORAGE_KEYS.serverBaseUrl in changes) {
    cachedBaseUrl = readBaseUrl(changes[STORAGE_KEYS.serverBaseUrl].newValue);
  }
  const trackingDefault = changes[STORAGE_KEYS.trackingEnabledByDefault]?.newValue;
  if (typeof trackingDefault === "boolean") cachedTrackingDefault = trackingDefault;
});

export function getCachedServerBaseUrl(): string {
  return cachedBaseUrl;
}

export function getCachedTrackingDefault(): boolean {
  return cachedTrackingDefault;
}
