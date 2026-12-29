import type { TrackedEmail } from "../lib/messages";

// On the row: the tracking id whose badge it carries. Also the "already
// handled" marker.
const BADGE_ATTR = "data-mt-badge";
// On the badge element itself, so a refresh can find and repaint it.
const BADGE_ID_ATTR = "data-mt-badge-id";

const RENDER_DEBOUNCE_MS = 150;

let cachedEmails: TrackedEmail[] = [];
let byTrackingId = new Map<string, TrackedEmail>();

/**
 * Gmail row markup differs across its "classic" and Material 3 layouts and
 * changes without notice, so instead of relying on positional selectors we
 * match rows by checking whether the tracked subject appears anywhere in the
 * row's text. It's a heuristic (can mis-badge threads that happen to share a
 * subject) but survives DOM refactors that would break class-based selectors.
 *
 * Refresh is driven by the background worker rather than a per-tab timer:
 * every open Gmail tab used to poll the API on its own 15s interval, so a
 * single tab left open made ~5,760 requests a day and N tabs multiplied that.
 * The background worker now polls once for the whole browser and pushes
 * updates here.
 */
export function startBadgeRenderer(): void {
  requestEmails();

  chrome.runtime.onMessage.addListener((message: { type?: string; emails?: TrackedEmail[] }) => {
    if (message?.type === "EMAILS_UPDATED" && message.emails) {
      applyEmails(message.emails);
    }
  });

  // Coming back to the tab is the moment stale badges are most visible, and
  // it's a much better refresh signal than a fixed interval.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") requestEmails();
  });

  const observer = new MutationObserver(scheduleRender);
  observer.observe(document.body, { childList: true, subtree: true });

  scheduleRender();
}

function requestEmails(): void {
  chrome.runtime.sendMessage(
    { type: "GET_EMAILS" },
    (response: { ok: boolean; emails?: TrackedEmail[] } | undefined) => {
      if (chrome.runtime.lastError) return;
      if (response?.ok && response.emails) applyEmails(response.emails);
    },
  );
}

function applyEmails(emails: TrackedEmail[]): void {
  cachedEmails = emails;
  byTrackingId = new Map(emails.map((email) => [email.trackingId, email]));
  scheduleRender();
}

// Gmail mutates the DOM constantly; without this every keystroke and hover
// triggered a full document scan.
let renderTimer: number | undefined;
function scheduleRender(): void {
  if (renderTimer !== undefined) return;
  renderTimer = setTimeout(() => {
    renderTimer = undefined;
    renderBadges();
  }, RENDER_DEBOUNCE_MS) as unknown as number;
}

function renderBadges(): void {
  if (cachedEmails.length === 0) return;

  for (const row of document.querySelectorAll<HTMLElement>('tr[role="row"]')) {
    const badgedId = row.getAttribute(BADGE_ATTR);

    if (badgedId) {
      const badge = row.querySelector<HTMLElement>(`span[${BADGE_ID_ATTR}]`);
      // Repaint in place. Previously any row with the marker was skipped
      // outright, so a "sent" badge never became "opened" until Gmail happened
      // to rebuild the row.
      if (badge) {
        const email = byTrackingId.get(badgedId);
        if (email) paintBadge(badge, email);
        continue;
      }
      // Marker survived but Gmail replaced the cell holding the badge - drop
      // the marker so the row can be matched again below.
      row.removeAttribute(BADGE_ATTR);
    }

    const text = row.textContent ?? "";
    const match = cachedEmails.find(
      (email) => email.subject !== "(no subject)" && text.includes(email.subject),
    );
    if (!match) continue;

    const badge = createBadge(match);
    row.setAttribute(BADGE_ATTR, match.trackingId);
    (row.querySelector("td:last-child") ?? row).appendChild(badge);
  }
}

function createBadge(email: TrackedEmail): HTMLElement {
  const badge = document.createElement("span");
  badge.setAttribute(BADGE_ID_ATTR, email.trackingId);
  badge.style.marginLeft = "6px";
  badge.style.fontSize = "12px";
  badge.style.whiteSpace = "nowrap";
  paintBadge(badge, email);
  return badge;
}

function paintBadge(badge: HTMLElement, email: TrackedEmail): void {
  const opened = email.openCount > 0;
  const lastOpened = email.lastOpenedAt ? formatTime(email.lastOpenedAt) : "?";

  // Only when it changes: setting textContent counts as a DOM mutation even if
  // the text is the same, which would trigger the observer above and re-render
  // forever.
  const mark = opened ? "✓✓" : "✓";
  if (badge.textContent !== mark) badge.textContent = mark;
  badge.style.color = opened ? "#1a73e8" : "#9aa0a6";
  badge.title = opened
    ? `Opened ${email.openCount}x, last at ${lastOpened}${
        email.clickCount > 0 ? `, ${email.clickCount} link click(s)` : ""
      }`
    : "Sent, not yet opened";
}

function formatTime(value: string): string {
  const date = new Date(value);
  return isNaN(date.getTime()) ? value : date.toLocaleString();
}
