import {
  STORAGE_KEYS,
  DEFAULT_SERVER_BASE_URL,
  getApiKey,
  originPattern,
  setApiKey,
  validateServerBaseUrl,
} from "../lib/config";

const serverUrlInput = document.getElementById("server-url") as HTMLInputElement;
const testButton = document.getElementById("test-connection") as HTMLButtonElement;
const connectionStatus = document.getElementById("connection-status") as HTMLDivElement;
const apiKeyInput = document.getElementById("api-key") as HTMLInputElement;
const apiKeyToggle = document.getElementById("api-key-toggle") as HTMLButtonElement;
const trackingDefaultInput = document.getElementById("tracking-default") as HTMLInputElement;
const notificationsInput = document.getElementById("notifications-enabled") as HTMLInputElement;
const saveButton = document.getElementById("save") as HTMLButtonElement;
const savedLabel = document.getElementById("saved") as HTMLSpanElement;

apiKeyToggle.addEventListener("click", () => {
  const isHidden = apiKeyInput.type === "password";
  apiKeyInput.type = isHidden ? "text" : "password";
  apiKeyToggle.textContent = isHidden ? "Hide" : "Show";
});

function setStatus(message: string, kind: "ok" | "error" | "neutral"): void {
  connectionStatus.textContent = message;
  connectionStatus.className = `hint${kind === "neutral" ? "" : ` status-${kind}`}`;
}

/**
 * The manifest only ships host permissions for workers.dev and loopback, so a
 * custom Worker domain has to be granted at runtime. This has to be called
 * from a click handler - Chrome rejects permission requests without a user
 * gesture.
 */
async function ensureHostPermission(serverBaseUrl: string): Promise<boolean> {
  const origins = [originPattern(serverBaseUrl)];
  if (await chrome.permissions.contains({ origins })) return true;
  return chrome.permissions.request({ origins });
}

async function testConnection(serverBaseUrl: string, apiKey: string): Promise<void> {
  setStatus("Testing...", "neutral");

  if (!(await ensureHostPermission(serverBaseUrl))) {
    setStatus("Permission denied - the extension can't call that server.", "error");
    return;
  }

  // Hits the authenticated endpoint rather than "/" so this checks the API key
  // too; a reachable server with a mismatched key is the more common failure.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`${serverBaseUrl}/api/emails`, {
      headers: { "X-Api-Key": apiKey },
      signal: controller.signal,
    });
    if (res.ok) {
      setStatus("Connected - server reachable and API key accepted.", "ok");
    } else if (res.status === 401) {
      setStatus("Server reachable, but the API key doesn't match.", "error");
    } else {
      setStatus(`Server responded with HTTP ${res.status}.`, "error");
    }
  } catch (err) {
    const reason = err instanceof Error && err.name === "AbortError" ? "timed out" : "unreachable";
    setStatus(`Could not reach the server (${reason}). Check the URL and that it's running.`, "error");
  } finally {
    clearTimeout(timeout);
  }
}

testButton.addEventListener("click", async () => {
  const validation = validateServerBaseUrl(serverUrlInput.value);
  if (!validation.ok) {
    setStatus(validation.error, "error");
    return;
  }
  serverUrlInput.value = validation.url;
  await testConnection(validation.url, apiKeyInput.value.trim());
});

async function load(): Promise<void> {
  const [data, apiKey] = await Promise.all([
    chrome.storage.sync.get([
      STORAGE_KEYS.serverBaseUrl,
      STORAGE_KEYS.trackingEnabledByDefault,
      STORAGE_KEYS.notificationsEnabled,
    ]),
    getApiKey(),
  ]);

  serverUrlInput.value = data[STORAGE_KEYS.serverBaseUrl] ?? DEFAULT_SERVER_BASE_URL;
  apiKeyInput.value = apiKey;
  trackingDefaultInput.checked = data[STORAGE_KEYS.trackingEnabledByDefault] ?? true;
  notificationsInput.checked = data[STORAGE_KEYS.notificationsEnabled] ?? true;
}

saveButton.addEventListener("click", async () => {
  const validation = validateServerBaseUrl(serverUrlInput.value);
  if (!validation.ok) {
    setStatus(validation.error, "error");
    return;
  }
  serverUrlInput.value = validation.url;

  // Saving an origin the extension can't call would leave tracking silently
  // broken, so the grant is part of saving rather than a separate step.
  if (!(await ensureHostPermission(validation.url))) {
    setStatus("Not saved - the extension needs permission to call that server.", "error");
    return;
  }

  // The API key goes to storage.local, not sync - see setApiKey().
  await Promise.all([
    chrome.storage.sync.set({
      [STORAGE_KEYS.serverBaseUrl]: validation.url,
      [STORAGE_KEYS.trackingEnabledByDefault]: trackingDefaultInput.checked,
      [STORAGE_KEYS.notificationsEnabled]: notificationsInput.checked,
    }),
    setApiKey(apiKeyInput.value.trim()),
  ]);

  setStatus("", "neutral");
  savedLabel.textContent = "Saved.";
  setTimeout(() => (savedLabel.textContent = ""), 2000);
});

void load();
