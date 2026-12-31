import type { operations } from "./merchant-api";
import { pageQuery, reference, requestKey, uuid } from "./merchant-input";
export type SubscriptionList = NonNullable<
  operations["listSubscriptions"]["parameters"]["query"]
>;
export type SubscriptionPage =
  operations["listSubscriptions"]["responses"][200]["content"]["application/json"];
export type Subscription = SubscriptionPage["data"][number];
export type SubscriptionInput =
  operations["createSubscription"]["requestBody"]["content"]["application/json"];
export type SubscriptionLink =
  operations["createSubscription"]["responses"][200]["content"]["application/json"];
export type SubscriptionDetail =
  operations["getSubscription"]["responses"][200]["content"]["application/json"];
export type SubscriptionChange =
  operations["changeSubscription"]["requestBody"]["content"]["application/json"];
export type SubscriptionUpdate = Pick<
  Subscription,
  | "id"
  | "provider"
  | "paymentId"
  | "amount"
  | "currency"
  | "cadence"
  | "status"
  | "revision"
  | "paid"
  | "nextDue"
>;
type Options = { idempotencyKey?: string };
type Consent = Omit<SubscriptionChange, "action">;
type Transport = <T>(
  path: string,
  body?: SubscriptionChange | SubscriptionInput,
  key?: string,
) => Promise<T>;
const path = "merchant/subscriptions";
const states = [
  "pending",
  "active",
  "due",
  "processing",
  "paused",
  "past_due",
  "review",
  "cancelled",
  "completed",
  "expired",
];
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const date = (v: string) =>
  typeof v === "string" && Number.isFinite(Date.parse(v));
const optionalDate = (v: string | null) => v === null || date(v);
function pricing(
  s: Pick<Subscription, "currency" | "provider" | "amount" | "cadence">,
) {
  return (
    ["week", "month", "year"].includes(s.cadence) &&
    positive(s.amount) &&
    s.amount <= 10000000 &&
    (s.provider === "jeko"
      ? s.currency === "XOF"
      : ["stripe", "adyen"].includes(s.provider) &&
        ["USD", "EUR"].includes(s.currency) &&
        s.amount >= 50)
  );
}
function terms(s: Subscription | SubscriptionInput) {
  return (
    pricing(s) &&
    typeof s.reference === "string" &&
    reference.test(s.reference) &&
    (s.cycles == null ||
      (positive(s.cycles) &&
        s.cycles >= ("id" in s ? 1 : 2) &&
        s.cycles <= 600)) &&
    (s.provider === "jeko"
      ? ["orange", "mtn", "moov", "wave", "djamo"].includes(s.method)
      : s.method === "hosted")
  );
}
export function validSubscription(s: SubscriptionUpdate) {
  return (
    !!s &&
    uuid.test(s.id) &&
    pricing(s) &&
    positive(s.revision) &&
    states.includes(s.status) &&
    Number.isSafeInteger(s.paid) &&
    s.paid >= 0 &&
    (s.paymentId === null || uuid.test(s.paymentId)) &&
    optionalDate(s.nextDue)
  );
}
function check(s: Subscription) {
  if (
    !validSubscription(s) ||
    s.environment !== "live" ||
    !terms(s) ||
    s.cycles === undefined ||
    (s.cycles !== null && s.paid > s.cycles) ||
    s.automatic !== (s.provider !== "jeko" && s.cycles !== 1) ||
    !date(s.createdAt) ||
    !date(s.updatedAt) ||
    !date(s.expiresAt) ||
    !optionalDate(s.anchor) ||
    (s.reason !== null && typeof s.reason !== "string")
  )
    throw Error("Invalid subscription");
}
function detail(s: SubscriptionDetail, id: string) {
  check(s);
  if (
    s.id !== id ||
    !Array.isArray(s.history) ||
    !s.history.length ||
    s.history.some(
      (h, i) =>
        h.revision !== s.revision - i ||
        !states.includes(h.status) ||
        !date(h.at) ||
        typeof h.source !== "string",
    ) ||
    !Array.isArray(s.payments) ||
    s.payments.some(
      (p) =>
        !uuid.test(p.id) ||
        !date(p.dueAt) ||
        !optionalDate(p.approvedAt) ||
        !["enrollment", "renewal", "approval"].includes(p.kind) ||
        !["pending", "unknown", "declined", "confirmed", "rejected"].includes(
          p.status,
        ),
    )
  )
    throw Error("Invalid subscription history");
  return s;
}
function route(id: string) {
  if (!uuid.test(id)) throw Error("Invalid subscription ID");
  return path + "/" + id;
}
export class Subscriptions {
  readonly #send: Transport;
  constructor(send: Transport) {
    this.#send = send;
  }
  async list(query: SubscriptionList = {}) {
    const { status, reference, limit, after } = query;
    const params = new URLSearchParams(pageQuery({ reference, limit, after }));
    if (status !== undefined) {
      if (!states.includes(status)) throw Error("Invalid status");
      params.set("status", status);
    }
    const page = await this.#send<SubscriptionPage>(
      path + (params.size ? "?" + params : ""),
    );
    if (
      !Array.isArray(page?.data) ||
      (page.nextCursor !== null && !uuid.test(page.nextCursor))
    )
      throw Error("Invalid subscription page");
    for (const s of page.data) {
      check(s);
      if (
        (status && status !== s.status) ||
        (reference && reference !== s.reference)
      )
        throw Error("Unexpected subscription");
    }
    return page;
  }
  async get(id: string) {
    return detail(await this.#send<SubscriptionDetail>(route(id)), id);
  }
  /** The returned private URL grants the payer access. Never log it. */
  async create(input: SubscriptionInput, options?: Options) {
    if (
      !input ||
      !terms(input) ||
      input.cycles === null ||
      Object.keys(input).some(
        (k) =>
          ![
            "reference",
            "provider",
            "amount",
            "currency",
            "method",
            "cadence",
            "cycles",
          ].includes(k),
      )
    )
      throw Error("Invalid subscription terms");
    const key = requestKey(
      "subscription",
      input.reference,
      options?.idempotencyKey,
    );
    const s = await this.#send<SubscriptionLink>(path, input, key);
    check(s);
    if (
      s.reference !== input.reference ||
      s.provider !== input.provider ||
      s.method !== input.method ||
      s.cadence !== input.cadence ||
      s.currency !== input.currency ||
      s.amount !== input.amount ||
      s.cycles !== (input.cycles ?? null)
    )
      throw Error("Unexpected subscription");
    checkLink(s);
    return s;
  }
  async change(id: string, input: SubscriptionChange, options?: Options) {
    const target = route(id) + "/change";
    if (
      input?.consent !== true ||
      !positive(input.revision) ||
      !["pause", "resume", "cancel"].includes(input.action)
    )
      throw Error("Explicit consent, action and revision required");
    const { action, consent, revision } = input,
      key = requestKey(
        "subscription",
        id + ":" + revision,
        options?.idempotencyKey,
      );
    const r = detail(
      await this.#send<SubscriptionDetail>(
        target,
        { action, consent, revision },
        key,
      ),
      id,
    );
    if (r.revision <= revision) throw Error("Stale subscription response");
    return r;
  }
  pause(id: string, input: Consent, options?: Options) {
    return this.change(id, { ...input, action: "pause" }, options);
  }
  resume(id: string, input: Consent, options?: Options) {
    return this.change(id, { ...input, action: "resume" }, options);
  }
  cancel(id: string, input: Consent, options?: Options) {
    return this.change(id, { ...input, action: "cancel" }, options);
  }
}

export function checkLink(s: Pick<SubscriptionLink, "id" | "url">) {
  if (s.url !== null) {
    let url: URL;
    try {
      url = new URL(s.url);
    } catch {
      throw Error("Invalid subscription link");
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.pathname !== "/pay" ||
      url.search ||
      !url.hash.startsWith("#sub_live_" + s.id + ".") ||
      !/^#sub_live_[a-f0-9-]{36}\.[a-zA-Z0-9_-]{43}$/.test(url.hash)
    )
      throw Error("Invalid subscription link");
  }
}
