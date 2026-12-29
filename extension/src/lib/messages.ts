export type TrackedEmail = {
  trackingId: string;
  subject: string;
  sender: string;
  recipients: string;
  isReply: boolean;
  sentAt: string;
  openCount: number;
  lastOpenedAt: string | null;
  clickCount: number;
};

export type RegisterEmailPayload = {
  trackingId: string;
  subject: string;
  sender: string;
  recipients: string;
  isReply: boolean;
  /** Original destinations of every link rewritten in the body, in send order. */
  links: string[];
};

export type RegisterEmailMessage = {
  type: "REGISTER_EMAIL";
  payload: RegisterEmailPayload;
};

export type GetEmailsMessage = { type: "GET_EMAILS" };

export type ExtensionMessage = RegisterEmailMessage | GetEmailsMessage;

export type GetEmailsResponse =
  | { ok: true; emails: TrackedEmail[] }
  | { ok: false; error: string };

export type RegisterEmailResponse =
  /** Queued durably. `delivered` says whether it also reached the server on this attempt. */
  | { ok: true; delivered: boolean }
  | { ok: false; error: string };
