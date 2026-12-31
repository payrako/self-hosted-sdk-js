import { validSubscription, type SubscriptionUpdate } from "./subscriptions";
import { validDispute, type DisputeUpdate } from "./disputes";
import { validRefund, type Refund } from "./refunds";
import { createHmac, timingSafeEqual } from "node:crypto";

type Status = "pending" | "confirmed" | "unknown" | "rejected" | "declined";
type Envelope = {
  id: string;
  tenant: string;
  timestamp: string;
  environment: "live";
};
const actions = [
  "opened",
  "changed",
  "reopened",
  "escalated",
  "reminder",
  "accept",
  "reopen",
  "resolved",
] as const;
export type ReconciliationEvent = Envelope & {
  type: `reconciliation.${(typeof actions)[number]}`;
  data: {
    id: string;
    kind:
      | "refund"
      | "payout"
      | "credit"
      | "payment"
      | "receipt"
      | "delivery"
      | "source";
    version: number;
    state: "open" | "resolved" | "accepted";
    severity: "critical" | "warning";
    issues: string[];
  };
};
export type LiveEvent = Envelope &
  (
    | { type: "webhook.test"; data: null }
    | {
        type: `payment.${Status}`;
        data: {
          id: string;
          orderId: string;
          provider: string;
          amount: number;
          method: string;
          currency: string;
          revision: number;
          status: Status;
        };
      }
  );
type HeaderBag = Headers | Record<string, string | string[] | undefined>;
function read(headers: HeaderBag, name: string) {
  const raw = headers instanceof Headers ? headers.get(name) : headers[name];
  if (typeof raw !== "string" || !raw || raw.length > 1024)
    throw Error("Invalid signature");
  return raw;
}

/** Verify the raw request before parsing it. Persist event.id to deduplicate deliveries. */
export function verifyLiveEvent(
  raw: string | Buffer,
  headers: HeaderBag,
  secret: string,
): LiveEvent {
  const event = verifyMerchantEvent(raw, headers, secret);
  if (isReconciliation(event)) throw Error("Invalid live event");
  return event;
}

export function isReconciliation(
  event: LiveEvent | ReconciliationEvent,
): event is ReconciliationEvent {
  return (
    typeof event.type === "string" && event.type.startsWith("reconciliation.")
  );
}

/** Verify the combined payment and opt-in reconciliation stream. */
export function verifyMerchantEvent(
  raw: string | Buffer,
  headers: HeaderBag,
  secret: string,
): LiveEvent | ReconciliationEvent {
  const result = verifyAllMerchantEvents(raw, headers, secret);
  if (result.type === "refund.updated") throw Error("Invalid live event");
  return result;
}
export type RefundEvent = Envelope & {
  type: "refund.updated";
  data: Pick<
    Refund,
    | "id"
    | "creditNoteId"
    | "paymentId"
    | "reference"
    | "provider"
    | "revision"
    | "amount"
    | "currency"
    | "status"
  >;
};
/** Use this verifier before subscribing a verified destination to refund updates. */
export function verifyAllMerchantEvents(
  raw: string | Buffer,
  headers: HeaderBag,
  secret: string,
): LiveEvent | ReconciliationEvent | RefundEvent {
  const event = verifyMerchantWebhook(raw, headers, secret);
  if (event.type === "dispute.updated") throw Error("Invalid live event");
  return event;
}
export type DisputeEvent = Envelope & {
  type: "dispute.updated";
  data: DisputeUpdate;
};
/** Preserves the verifier contract through version 0.5. */
export function verifyMerchantWebhook(
  raw: string | Buffer,
  headers: HeaderBag,
  secret: string,
): LiveEvent | ReconciliationEvent | RefundEvent | DisputeEvent {
  const event = verifySubscriptionWebhook(raw, headers, secret);
  if (event.type === "subscription.updated") throw Error("Invalid live event");
  return event;
}
export type SubscriptionEvent = Envelope & {
  type: "subscription.updated";
  data: SubscriptionUpdate;
};
export function verifySubscriptionWebhook(
  raw: string | Buffer,
  headers: HeaderBag,
  secret: string,
):
  | LiveEvent
  | ReconciliationEvent
  | RefundEvent
  | DisputeEvent
  | SubscriptionEvent {
  const id = read(headers, "webhook-id"),
    time = read(headers, "webhook-timestamp"),
    signature = read(headers, "webhook-signature");
  if (
    !/^whsec_[A-Za-z0-9+/]{43}=$/.test(secret) ||
    !/^\d{10}$/.test(time) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(time)) > 300
  )
    throw Error("Invalid signature");
  const expected = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(id + "." + time + ".")
    .update(raw)
    .digest();
  if (
    !signature
      .split(" ")
      .some(
        (part) =>
          /^v1,[A-Za-z0-9+/]{43}=$/.test(part) &&
          timingSafeEqual(expected, Buffer.from(part.slice(3), "base64")),
      )
  )
    throw Error("Invalid signature");
  const event:
    | LiveEvent
    | ReconciliationEvent
    | RefundEvent
    | DisputeEvent
    | SubscriptionEvent = JSON.parse(raw.toString());
  if (
    event?.id !== id ||
    event.environment !== "live" ||
    typeof event.tenant !== "string" ||
    !event.tenant ||
    typeof event.timestamp !== "string" ||
    !Number.isFinite(Date.parse(event.timestamp))
  )
    throw Error("Invalid live event");
  if (event.type === "subscription.updated") {
    if (!validSubscription(event.data)) throw Error("Invalid live event");
    return event;
  }
  if (event.type === "dispute.updated") {
    if (!validDispute(event.data)) throw Error("Invalid live event");
    return event;
  }
  if (event.type === "refund.updated") {
    if (!validRefund(event.data)) throw Error("Invalid live event");
    return event;
  }
  if (isReconciliation(event)) {
    const data = event.data;
    const state =
      event.type === "reconciliation.accept"
        ? "accepted"
        : event.type === "reconciliation.resolved"
          ? "resolved"
          : "open";
    if (
      !actions.some((a) => "reconciliation." + a === event.type) ||
      !data ||
      typeof data.id !== "string" ||
      !data.id ||
      !Number.isSafeInteger(data.version) ||
      data.version < 1 ||
      data.state !== state ||
      !["critical", "warning"].includes(data.severity) ||
      ![
        "payout",
        "refund",
        "credit",
        "payment",
        "receipt",
        "source",
        "delivery",
      ].includes(data.kind) ||
      !Array.isArray(data.issues) ||
      !data.issues.length ||
      !data.issues.every(
        (i) => typeof i === "string" && /^[a-z_]{1,64}$/.test(i),
      )
    )
      throw Error("Invalid live event");
    return event;
  }
  const data = event.data;
  if (
    event.type === "webhook.test"
      ? data !== null
      : !data ||
        typeof data.id !== "string" ||
        typeof data.orderId !== "string" ||
        typeof data.provider !== "string" ||
        typeof data.method !== "string" ||
        typeof data.currency !== "string" ||
        !Number.isSafeInteger(data.amount) ||
        data.amount <= 0 ||
        !Number.isSafeInteger(data.revision) ||
        data.revision <= 0 ||
        !["pending", "confirmed", "unknown", "rejected", "declined"].includes(
          data.status,
        ) ||
        event.type !== "payment." + data.status
  )
    throw Error("Invalid live event");
  return event;
}
