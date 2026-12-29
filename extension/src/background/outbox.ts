import { registerEmail } from "../lib/api";
import type { RegisterEmailPayload } from "../lib/messages";

const OUTBOX_KEY = "mt_registration_outbox";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const BASE_BACKOFF_MS = 5000;
// Low enough that fixing the settings gets queued emails registered soon after.
const MAX_BACKOFF_MS = 15 * 60 * 1000;

type OutboxEntry = {
  payload: RegisterEmailPayload;
  queuedAt: number;
  attempts: number;
  /** Epoch ms before which no further attempt should be made. */
  nextAttemptAt: number;
  /** The user has been told this one needs their attention. */
  reported?: boolean;
};

/**
 * Durable queue of email registrations awaiting the backend.
 *
 * By the time a registration is attempted the tracking pixel and rewritten
 * links are already in the recipient's copy of the email, so dropping it means
 * the recipient holds links this server will refuse to redirect. An in-memory
 * retry couldn't survive the service worker being torn down mid-flight, which
 * Chrome does aggressively, so the queue lives in storage.local and is drained
 * on every alarm tick.
 */
async function readOutbox(): Promise<OutboxEntry[]> {
  const data = await chrome.storage.local.get(OUTBOX_KEY);
  return Array.isArray(data[OUTBOX_KEY]) ? (data[OUTBOX_KEY] as OutboxEntry[]) : [];
}

let lastUpdate: Promise<unknown> = Promise.resolve();

/**
 * The only way the queue is written. chrome.storage has no transactions, so
 * read-modify-write cycles run one at a time or they overwrite each other's
 * entries. Never do network work inside `change`: a stalled request would hold
 * up saving the next sent email.
 */
function updateOutbox(change: (entries: OutboxEntry[]) => OutboxEntry[]): Promise<OutboxEntry[]> {
  const update = lastUpdate.then(async () => {
    const entries = change(await readOutbox());
    await chrome.storage.local.set({ [OUTBOX_KEY]: entries });
    return entries;
  });
  lastUpdate = update.catch(() => {}); // one failed write mustn't block later ones
  return update;
}

export async function enqueueRegistration(payload: RegisterEmailPayload): Promise<void> {
  await updateOutbox((entries) =>
    entries.some((e) => e.payload.trackingId === payload.trackingId)
      ? entries
      : [...entries, { payload, queuedAt: Date.now(), attempts: 0, nextAttemptAt: 0 }],
  );
}

export type FlushResult = {
  delivered: number;
  pending: number;
  /** Entries abandoned this pass, or stuck until the settings are fixed - surfaced to the user. */
  failed: { payload: RegisterEmailPayload; error: string; willRetry: boolean }[];
};

export async function flushOutbox(): Promise<FlushResult> {
  const entries = await readOutbox();
  if (entries.length === 0) return { delivered: 0, pending: 0, failed: [] };

  const now = Date.now();
  // What to do with each entry this pass handled: its rescheduled form, or null
  // to remove it. Entries not in here are left as they are.
  const handled = new Map<string, OutboxEntry | null>();
  const failed: FlushResult["failed"] = [];
  let delivered = 0;

  for (const entry of entries) {
    if (entry.nextAttemptAt > now) continue;
    const id = entry.payload.trackingId;

    if (now - entry.queuedAt > MAX_AGE_MS) {
      failed.push({ payload: entry.payload, error: "gave up after 24 hours", willRetry: false });
      handled.set(id, null);
      continue;
    }

    const outcome = await registerEmail(entry.payload);

    if (outcome.status === "ok") {
      delivered++;
      handled.set(id, null);
      continue;
    }
    if (outcome.status === "permanent") {
      failed.push({ payload: entry.payload, error: outcome.error, willRetry: false });
      handled.set(id, null);
      continue;
    }

    // Exponential backoff, honouring Retry-After when the server sent one.
    const attempts = entry.attempts + 1;
    const backoff =
      outcome.retryAfterMs ?? Math.min(BASE_BACKOFF_MS * 2 ** (attempts - 1), MAX_BACKOFF_MS);
    let reported = entry.reported;
    if (outcome.needsUser && !reported) {
      failed.push({ payload: entry.payload, error: outcome.error, willRetry: true });
      reported = true;
    }
    handled.set(id, { ...entry, attempts, nextAttemptAt: now + backoff, reported });
  }

  // Applied to the queue as it is now, not as it was before the requests above:
  // emails may have been queued, or delivered by another flush, in the meantime.
  const remaining = await updateOutbox((current) =>
    current.flatMap((entry) => {
      const next = handled.get(entry.payload.trackingId);
      return next === undefined ? [entry] : next === null ? [] : [next];
    }),
  );
  return { delivered, pending: remaining.length, failed };
}

export async function outboxSize(): Promise<number> {
  return (await readOutbox()).length;
}
