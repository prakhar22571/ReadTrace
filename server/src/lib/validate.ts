/**
 * Runtime validation for request bodies. The extension is the only intended
 * caller, but the API key is a single shared secret sitting in a browser
 * profile - anything holding it can post arbitrary JSON, so shape and length
 * are checked here rather than trusted from the TypeScript types.
 *
 * Wrong shapes are rejected, but anything merely too long is cut to size: the
 * email has already been sent by now, and refusing to register it would break
 * its links for the recipient over a field that is only displayed.
 */

export type ValidationError = { field: string; message: string };

export type RegisterEmailBody = {
  trackingId: string;
  subject: string;
  sender: string;
  recipients: string;
  isReply: boolean;
  links: string[];
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const LIMITS = {
  subject: 2000,
  sender: 320,
  recipients: 4000,
  url: 2048,
  links: 200,
} as const;

function str(
  value: unknown,
  field: string,
  max: number,
  errors: ValidationError[],
  { required }: { required: boolean },
): string {
  if (value === undefined || value === null) {
    if (required) errors.push({ field, message: "is required" });
    return "";
  }
  if (typeof value !== "string") {
    errors.push({ field, message: "must be a string" });
    return "";
  }
  const trimmed = value.trim();
  if (required && trimmed.length === 0) {
    errors.push({ field, message: "must not be empty" });
    return "";
  }
  return trimmed.slice(0, max);
}

/**
 * Normalises every destination through the URL parser so the value stored at
 * registration is byte-identical to what the click route derives from its own
 * `?u=` parse. Anything that doesn't round-trip to http/https, or is over the
 * limits, is dropped rather than rejected: a single odd link in a message body
 * shouldn't fail registration and leave the whole email untracked. A dropped
 * http(s) link still works, it just asks the recipient before continuing.
 */
function normaliseLinks(value: unknown, errors: ValidationError[]): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    errors.push({ field: "links", message: "must be an array" });
    return [];
  }

  const out = new Set<string>();
  for (const entry of value.slice(0, LIMITS.links)) {
    if (typeof entry !== "string" || entry.length > LIMITS.url) continue;
    try {
      const url = new URL(entry);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      out.add(url.toString());
    } catch {
      continue;
    }
  }
  return Array.from(out);
}

export function parseRegisterEmailBody(
  raw: unknown,
): { ok: true; value: RegisterEmailBody } | { ok: false; errors: ValidationError[] } {
  const errors: ValidationError[] = [];

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: [{ field: "body", message: "must be a JSON object" }] };
  }
  const body = raw as Record<string, unknown>;

  // Not cut to size: that could turn an invalid id into a valid one.
  const trackingId = str(body.trackingId, "trackingId", Infinity, errors, { required: true });
  if (trackingId && !UUID_PATTERN.test(trackingId)) {
    errors.push({ field: "trackingId", message: "must be a UUID" });
  }

  const subject = str(body.subject, "subject", LIMITS.subject, errors, { required: true });
  const recipients = str(body.recipients, "recipients", LIMITS.recipients, errors, { required: true });
  const sender = str(body.sender, "sender", LIMITS.sender, errors, { required: false });

  if (body.isReply !== undefined && typeof body.isReply !== "boolean") {
    errors.push({ field: "isReply", message: "must be a boolean" });
  }

  const links = normaliseLinks(body.links, errors);

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: { trackingId, subject, sender, recipients, isReply: body.isReply === true, links },
  };
}
