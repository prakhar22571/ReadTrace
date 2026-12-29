import { fetchTrackedEmails } from "../lib/api";
import { areNotificationsEnabled } from "../lib/config";
import { enqueueRegistration, flushOutbox, type FlushResult } from "./outbox";
import type {
  ExtensionMessage,
  GetEmailsResponse,
  RegisterEmailResponse,
  TrackedEmail,
} from "../lib/messages";

const REFRESH_ALARM = "mt-refresh-emails";
const SEEN_OPENS_KEY = "mt_seen_open_tracking_ids";

/**
 * One poll for the whole browser instead of one per Gmail tab.
 *
 * Every content script used to run its own 15s timer, so a single tab left
 * open cost ~5,760 API requests a day and each extra tab multiplied it. The
 * alarm below is the only scheduled fetch; tabs read this cache and get pushed
 * updates when it changes.
 *
 * The service worker can be torn down at any time, which resets this to empty.
 * That's fine - it just means the next GET_EMAILS misses and refetches.
 */
const CACHE_TTL_MS = 60_000;
let cache: { emails: TrackedEmail[]; fetchedAt: number } | null = null;
let inFlight: Promise<TrackedEmail[]> | null = null;

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: 3 });
});

// onInstalled doesn't fire when the worker restarts for an already-installed
// extension, so make sure the alarm exists on every startup too.
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: 3 });
});

async function getEmails(force: boolean): Promise<TrackedEmail[]> {
  if (!force && cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS) {
    return cache.emails;
  }
  // Several tabs becoming visible at once shouldn't each trigger a fetch.
  if (inFlight) return inFlight;

  inFlight = fetchTrackedEmails()
    .then((emails) => {
      cache = { emails, fetchedAt: Date.now() };
      return emails;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

async function broadcastToGmailTabs(emails: TrackedEmail[]): Promise<void> {
  const tabs = await chrome.tabs.query({ url: "https://mail.google.com/*" });
  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id === undefined) return;
      try {
        await chrome.tabs.sendMessage(tab.id, { type: "EMAILS_UPDATED", emails });
      } catch {
        // No content script in that tab (still loading, or a page the script
        // doesn't run on). Nothing to do.
      }
    }),
  );
}

/**
 * Content scripts and the popup are the only senders, but a message is still
 * untrusted input: check the shape before acting on it, and ignore anything
 * that didn't come from this extension.
 */
function isOwnSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id) return false;
  // Content-script senders have a tab and a URL; extension pages (popup,
  // options) have neither but do have an extension-origin URL.
  if (sender.tab) return sender.tab.url?.startsWith("https://mail.google.com/") ?? true;
  return sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`) ?? false;
}

chrome.runtime.onMessage.addListener((message: ExtensionMessage, sender, sendResponse) => {
  if (!isOwnSender(sender)) return false;
  if (typeof message?.type !== "string") return false;

  handleMessage(message).then(sendResponse);
  return true; // keep the message channel open for the async response
});

async function handleMessage(message: ExtensionMessage) {
  switch (message.type) {
    case "REGISTER_EMAIL": {
      try {
        // Queue first, send second. The email is already out of the compose
        // window with tracking markup in it, so the registration has to
        // outlive this worker being torn down mid-request.
        await enqueueRegistration(message.payload);
        const result = await flushOutbox();
        await reportFailures(result);

        // A newly sent email should show up without waiting for the next tick.
        if (result.delivered > 0) void refreshAndBroadcast().catch(() => {});

        return { ok: true, delivered: result.delivered > 0 } satisfies RegisterEmailResponse;
      } catch (err) {
        return { ok: false, error: String(err) } satisfies RegisterEmailResponse;
      }
    }
    case "GET_EMAILS": {
      try {
        return { ok: true, emails: await getEmails(false) } satisfies GetEmailsResponse;
      } catch (err) {
        return { ok: false, error: String(err) } satisfies GetEmailsResponse;
      }
    }
    default:
      return undefined;
  }
}

async function refreshAndBroadcast(): Promise<TrackedEmail[]> {
  const emails = await getEmails(true);
  await broadcastToGmailTabs(emails);
  return emails;
}

/**
 * A registration that is stuck (wrong API key, wrong server URL) or abandoned
 * otherwise fails silently, leaving the sender believing an email is tracked
 * when the recipient holds links the server will refuse to redirect. The
 * notifications permission is already granted for open alerts, so reuse it.
 */
async function reportFailures(result: FlushResult): Promise<void> {
  for (const { payload, error, willRetry } of result.failed) {
    chrome.notifications.create(`mt-register-failed-${payload.trackingId}`, {
      type: "basic",
      iconUrl: "public/icons/icon128.png",
      title: "Tracking not registered",
      message: willRetry
        ? `"${payload.subject}" was sent but the server refused to register it (${error}). Check the server URL and API key in Settings. Retrying for 24 hours.`
        : `"${payload.subject}" was sent but couldn't be registered (${error}). Its links won't work for the recipient.`,
    });
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== REFRESH_ALARM) return;

  // Drain anything left over from a send made while the backend was down.
  try {
    await reportFailures(await flushOutbox());
  } catch {
    // Retried on the next tick.
  }

  let emails: TrackedEmail[];
  try {
    emails = await refreshAndBroadcast();
  } catch {
    return; // Backend unreachable or misconfigured; skip this tick.
  }

  if (!(await areNotificationsEnabled())) return;

  try {
    const seenData = await chrome.storage.local.get(SEEN_OPENS_KEY);
    const seen: string[] = Array.isArray(seenData[SEEN_OPENS_KEY]) ? seenData[SEEN_OPENS_KEY] : [];
    const seenSet = new Set(seen);

    const newlyOpened = emails.filter((e) => e.openCount > 0 && !seenSet.has(e.trackingId));

    for (const email of newlyOpened) {
      seenSet.add(email.trackingId);
      chrome.notifications.create(`mt-open-${email.trackingId}`, {
        type: "basic",
        iconUrl: "public/icons/icon128.png",
        title: "Email opened",
        message: `"${email.subject}" was opened by ${email.recipients}`,
      });
    }

    if (newlyOpened.length > 0) {
      await chrome.storage.local.set({ [SEEN_OPENS_KEY]: Array.from(seenSet) });
    }
  } catch {
    // Notification bookkeeping failed; the badges are still up to date.
  }
});
