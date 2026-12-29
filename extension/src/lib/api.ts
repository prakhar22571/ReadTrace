import { getApiKey, getServerBaseUrl } from "./config";
import type { RegisterEmailPayload, TrackedEmail } from "./messages";

const REQUEST_TIMEOUT_MS = 15000;

async function authedFetch(path: string, init?: RequestInit): Promise<Response> {
  const [baseUrl, apiKey] = await Promise.all([getServerBaseUrl(), getApiKey()]);

  // Without a timeout a stalled connection holds the service worker open until
  // Chrome kills it, which loses whatever it was in the middle of.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(`${baseUrl}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        ...(init?.headers ?? {}),
        "X-Api-Key": apiKey,
      },
    });
  } finally {
    clearTimeout(timeout);
  }
}

export type RegisterOutcome =
  /** Registered (or already known to the server). */
  | { status: "ok" }
  /**
   * Worth another attempt later. `needsUser` means it won't work until the
   * settings are fixed (wrong key or URL), so the user should hear about it now.
   */
  | { status: "retry"; error: string; retryAfterMs?: number; needsUser?: boolean }
  /** The server rejected the payload itself, so it won't succeed on a retry. */
  | { status: "permanent"; error: string };

/**
 * Sends one registration attempt and classifies the result. Retrying is the
 * caller's job (see background/outbox.ts) because the pixel and links are
 * already baked into the email by the time this runs - the attempt has to
 * survive the service worker being torn down, which an in-memory retry loop
 * here could not.
 */
export async function registerEmail(payload: RegisterEmailPayload): Promise<RegisterOutcome> {
  let res: Response;
  try {
    res = await authedFetch("/api/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    return { status: "retry", error: String(err) };
  }

  if (res.ok) return { status: "ok" };

  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("Retry-After"));
    return {
      status: "retry",
      error: "rate limited",
      retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined,
    };
  }

  if (res.status >= 500) return { status: "retry", error: `HTTP ${res.status}` };

  if (res.status === 400) return { status: "permanent", error: `HTTP ${res.status}` };

  return { status: "retry", error: `HTTP ${res.status}`, needsUser: true };
}

export async function fetchTrackedEmails(): Promise<TrackedEmail[]> {
  const res = await authedFetch("/api/emails");
  if (!res.ok) {
    throw new Error(`fetchTrackedEmails failed: ${res.status}`);
  }
  const data = (await res.json()) as { emails: TrackedEmail[] };
  return data.emails;
}
