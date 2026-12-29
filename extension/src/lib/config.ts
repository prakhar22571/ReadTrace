export const STORAGE_KEYS = {
  apiKey: "mt_api_key",
  serverBaseUrl: "mt_server_base_url",
  trackingEnabledByDefault: "mt_tracking_enabled_default",
  notificationsEnabled: "mt_notifications_enabled",
} as const;

export const DEFAULT_SERVER_BASE_URL = "http://127.0.0.1:8787";

// Must match the http:// hosts in the manifest's host_permissions.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

/**
 * The backend URL is user-supplied and everything else keys off it - the
 * pixel/link origins baked into outgoing mail, and the origin we ask Chrome
 * for host permission on. Plain HTTP is only allowed for loopback (local
 * `wrangler dev`); anything else would put tracking traffic, and the API key
 * header, on the wire in clear text.
 */
export function validateServerBaseUrl(
  input: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = input.trim().replace(/\/+$/, "");
  if (trimmed.length === 0) {
    return { ok: false, error: "Enter the backend server URL." };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: "That isn't a valid URL (include http:// or https://)." };
  }

  const isLoopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol === "http:" && !isLoopback) {
    return { ok: false, error: "Use https:// - plain http is only allowed for localhost." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "The URL must start with http:// or https://." };
  }
  if (url.username || url.password) {
    return { ok: false, error: "Remove the username/password from the URL." };
  }
  if (url.search || url.hash) {
    return { ok: false, error: "Remove the query string and fragment from the URL." };
  }

  // The server only answers at the root, so drop any path, such as a pasted
  // .../dashboard address.
  return { ok: true, url: url.origin };
}

/** The match pattern Chrome needs to allow the service worker to call this origin. */
export function originPattern(serverBaseUrl: string): string {
  return `${new URL(serverBaseUrl).origin}/*`;
}

export async function getServerBaseUrl(): Promise<string> {
  const data = await chrome.storage.sync.get(STORAGE_KEYS.serverBaseUrl);
  const url = data[STORAGE_KEYS.serverBaseUrl];
  return typeof url === "string" && url.length > 0
    ? url.replace(/\/+$/, "")
    : DEFAULT_SERVER_BASE_URL;
}

/**
 * Must match the API_KEY secret set on the backend (`wrangler secret put
 * API_KEY`); set in Settings.
 *
 * Kept in storage.local rather than storage.sync: sync replicates to every
 * Chrome profile signed into the same Google account, which spreads the
 * credential to machines that never asked for it. Neither area is encrypted,
 * so the goal here is just to stop it travelling.
 */
export async function getApiKey(): Promise<string> {
  const local = await chrome.storage.local.get(STORAGE_KEYS.apiKey);
  const key = local[STORAGE_KEYS.apiKey];
  if (typeof key === "string" && key.length > 0) return key;

  // One-time move for installs that stored the key in sync. Reading is the
  // only reliable hook for this - there's no upgrade event that fires before
  // the first API call.
  const synced = await chrome.storage.sync.get(STORAGE_KEYS.apiKey);
  const legacy = synced[STORAGE_KEYS.apiKey];
  if (typeof legacy === "string" && legacy.length > 0) {
    await chrome.storage.local.set({ [STORAGE_KEYS.apiKey]: legacy });
    await chrome.storage.sync.remove(STORAGE_KEYS.apiKey);
    return legacy;
  }

  return "";
}

export async function setApiKey(value: string): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.apiKey]: value });
  // Clear any copy left behind by an older version.
  await chrome.storage.sync.remove(STORAGE_KEYS.apiKey);
}

export async function isTrackingEnabledByDefault(): Promise<boolean> {
  const data = await chrome.storage.sync.get(
    STORAGE_KEYS.trackingEnabledByDefault,
  );
  const value = data[STORAGE_KEYS.trackingEnabledByDefault];
  return typeof value === "boolean" ? value : true;
}

export async function areNotificationsEnabled(): Promise<boolean> {
  const data = await chrome.storage.sync.get(
    STORAGE_KEYS.notificationsEnabled,
  );
  const value = data[STORAGE_KEYS.notificationsEnabled];
  return typeof value === "boolean" ? value : true;
}
