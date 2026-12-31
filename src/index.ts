import { createHmac, timingSafeEqual } from "node:crypto";
import { Billing } from "./billing";
export type * from "./billing";
import { Subscriptions } from "./subscriptions";
export type {
  Subscription,
  SubscriptionInput,
  SubscriptionList,
  SubscriptionPage,
  SubscriptionLink,
  SubscriptionDetail,
  SubscriptionChange,
  SubscriptionUpdate,
} from "./subscriptions";
import { Disputes } from "./disputes";
export type {
  DisputeList,
  Dispute,
  DisputeDetail,
  DisputePage,
  DisputeRequirements,
  DisputeResponse,
  DisputeUpdate,
} from "./disputes";
import { Reconciliation } from "./reconciliation";
export type {
  RefundReconciliation,
  ReconciliationList,
  ReconciliationPage,
} from "./reconciliation";
import { Refunds } from "./refunds";
export type {
  Refund,
  RefundInput,
  RefundBalance,
  RefundPage,
  RefundList,
} from "./refunds";
import { CheckoutSessions } from "./checkout";
export type {
  CheckoutInput,
  CheckoutLink,
  CheckoutList,
  CheckoutPage,
  CheckoutSession,
} from "./checkout";
import { Payments } from "./payments";
export type {
  Payment,
  PaymentInput,
  PaymentList,
  PaymentPage,
} from "./payments";
import type { components, paths } from "./api";
type Builtin = components["schemas"]["Policy"]["order"][number];
export type Provider<Extra extends string = never> = Builtin | Extra;

// Extend only literal processor identifiers in generated v1 types, preserving discriminated unions.
type WithProviders<Value, Extra extends string> = [Extra] extends [never]
  ? Value
  : Value extends Builtin
    ? Value | Extra
    : Value extends object
      ? { [Key in keyof Value]: WithProviders<Value[Key], Extra> }
      : Value;
type BaseCommand = components["schemas"]["Command"];
type JekoRedirect = "orange" | "wave" | "djamo";
type JekoUssd = "mtn" | "moov";
export type JekoPayment = Omit<
  Extract<BaseCommand, { kind: "payment" }>,
  "boundTo"
> & {
  boundTo: "jeko";
  currency: "XOF";
  capture?: "auto";
  scenario?: "normal";
  direct: { paymentMethod: JekoRedirect | JekoUssd; payerPhone: string };
};
export type JekoAction =
  | { type: "redirect"; paymentMethod: JekoRedirect; url: string }
  | { type: "ussd"; paymentMethod: JekoUssd };
export type Command<Extra extends string = never> =
  | (WithProviders<BaseCommand, Exclude<Extra, "jeko">> & { direct?: never })
  | ("jeko" extends Extra ? JekoPayment : never);
export type Operation<Extra extends string = never> = WithProviders<
  components["schemas"]["Operation"],
  Extra
>;
export type Rule<Extra extends string = never> = WithProviders<
  components["schemas"]["Policy"],
  Extra
> &
  ([Extra] extends [never]
    ? unknown
    : { weights?: Partial<Record<Provider<Extra>, number>> });
type Accounts<Extra extends string> = WithProviders<
  paths["/v1/accounts"]["get"]["responses"][200]["content"]["application/json"],
  Extra
> &
  ("jeko" extends Extra
    ? {
        direct?: {
          jeko?: {
            currencies: "XOF"[];
            methods: JekoPayment["direct"]["paymentMethod"][];
            phonePattern: string;
          };
        };
      }
    : unknown);
export type Capabilities = Record<
  string,
  Record<string, "simulated" | "sandbox" | "unverified_adapter" | "unavailable">
>;
export type Schedule = components["schemas"]["Schedule"];
type Detail =
  paths["/v1/operations/{id}"]["get"]["responses"][200]["content"]["application/json"];
export class PayrakoError extends Error {
  constructor(
    public status: number,
    public code: string,
    public requestId: string,
  ) {
    super(code);
  }
}
export type Environment = "sandbox" | "production";
export type ClientOptions = {
  apiKey: string;
  baseUrl?: string;
  environment?: Environment;
};
export class Payrako<Extra extends string = never> {
  readonly payments: Payments;
  readonly billing: Billing;
  readonly subscriptions: Subscriptions;
  readonly disputes: Disputes;
  readonly refunds: Refunds;
  readonly reconciliation: Reconciliation;
  readonly checkout: CheckoutSessions;
  readonly #key: string;
  readonly #origin: string;
  get environment(): Environment {
    return this.#key.startsWith("prk_live_") ? "production" : "sandbox";
  }
  constructor(options: ClientOptions) {
    if (options.environment !== undefined) {
      const prefix =
        options.environment === "production" ? "prk_live_" : "prk_test_";
      if (
        (options.environment !== "sandbox" &&
          options.environment !== "production") ||
        !options.apiKey.startsWith(prefix) ||
        !/^[\w-]+$/.test(options.apiKey.slice(prefix.length))
      )
        throw Error("API key does not match the requested environment");
    }
    const url = new URL(options.baseUrl ?? "http://127.0.0.1:4600");
    if (
      url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(url.hostname)
      )
    )
      throw Error("HTTPS required");
    if (
      options.apiKey.startsWith("prk_live_") &&
      (!options.baseUrl ||
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash)
    )
      throw Error("Explicit HTTPS origin required for a live key");
    this.billing = new Billing((path, body, key) =>
      this.#send(path, body, key),
    );
    this.subscriptions = new Subscriptions((path, body, key) =>
      this.#send(path, body, key),
    );
    this.disputes = new Disputes((path, body, key) =>
      this.#send(path, body, key),
    );
    this.reconciliation = new Reconciliation((path) => this.#send(path));
    this.refunds = new Refunds((path, body, key) =>
      this.#send(path, body, key),
    );
    this.checkout = new CheckoutSessions((path, body, key) =>
      this.#send(path, body, key),
    );
    this.payments = new Payments((path, body, key) =>
      this.#send(path, body, key),
    );
    this.#origin = url.origin;
    this.#key = options.apiKey;
  }
  async #send<T>(
    path: string,
    body?: unknown,
    key?: string,
    method = body ? "POST" : "GET",
  ): Promise<T> {
    const live = path.startsWith("merchant/");
    if (live !== this.#key.startsWith("prk_live_"))
      throw Error("Use a live key exclusively with payments");
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: "Bearer " + this.#key,
      "Payrako-Environment": this.environment,
    };
    if (key) headers["Idempotency-Key"] = key;
    const response = await fetch(this.#origin + "/v1/" + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(live ? 30000 : 10000),
    });
    const result = await response.json().catch(() => {
      throw new PayrakoError(
        response.status,
        "invalid_response",
        response.headers.get("x-request-id") ?? "",
      );
    });
    if (!response.ok)
      throw new PayrakoError(response.status, result.code, result.requestId);
    return result as T;
  }
  capabilities() {
    return this.#send<Capabilities>("capabilities");
  }
  accounts() {
    return this.#send<Accounts<Extra>>("accounts");
  }
  setProvider(provider: Provider<Extra>, enabled: boolean) {
    return this.#send<Accounts<Extra>>("accounts", { provider, enabled });
  }
  rules() {
    return this.#send<{ version: number; policy: Rule<Extra> }>("rules");
  }
  create(command: Command<Extra>, idempotencyKey: string) {
    return this.#send<Operation<Extra>>("operations", command, idempotencyKey);
  }
  get(id: string) {
    return this.#send<
      WithProviders<Detail, Extra> &
        ("jeko" extends Extra ? { nextAction?: JekoAction } : unknown)
    >("operations/" + encodeURIComponent(id));
  }
  list(cursor?: string) {
    return this.#send<{ items: Operation<Extra>[]; next: string | null }>(
      "operations" + (cursor ? "?before=" + encodeURIComponent(cursor) : ""),
    );
  }
  publish(policy: Rule<Extra>, expected: number) {
    return this.#send<{ version: number; policy: Rule<Extra> }>("rules", {
      expected,
      policy,
    });
  }
  simulate(policy: Rule<Extra>, request: Command<Extra>, key: string) {
    return this.#send<Operation<Extra>["routing"]>("simulate", {
      policy,
      request,
      key,
    });
  }
  schedule(config: Schedule, key: string) {
    return this.#send<{ id: string; status: string }>("schedules", config, key);
  }
  updateSchedule(id: string, status: "active" | "paused" | "revoked") {
    return this.#send<{ id: string; status: string }>(
      "schedules/" + encodeURIComponent(id),
      { status },
      undefined,
      "PATCH",
    );
  }
}
/** Build once per merchant. Selection never mutates other callers or pending requests. */
export class MerchantEnvironments<Extra extends string = never> {
  readonly #sandbox: Payrako<Extra>;
  readonly #production?: Payrako<Extra>;
  constructor(options: {
    sandbox: Omit<ClientOptions, "environment">;
    production?: { apiKey: string; baseUrl: string };
  }) {
    this.#sandbox = new Payrako<Extra>({
      ...options.sandbox,
      environment: "sandbox",
    });
    if (options.production)
      this.#production = new Payrako<Extra>({
        ...options.production,
        environment: "production",
      });
  }
  select(environment: Environment): Payrako<Extra> {
    if (environment === "sandbox") return this.#sandbox;
    if (environment === "production" && this.#production)
      return this.#production;
    throw Error("Environment unavailable for this merchant");
  }
}

export function verifyEvent(
  body: string,
  signature: string,
  secret: string,
): components["schemas"]["Event"] {
  const [time, hex, ...extra] = signature.split(".");
  const mac = createHmac("sha256", secret)
    .update(time + "." + body)
    .digest();
  if (
    extra.length ||
    !/^\d{13}$/.test(time) ||
    Math.abs(Date.now() - Number(time)) > 300000 ||
    !/^[a-f0-9]{64}$/.test(hex) ||
    !timingSafeEqual(mac, Buffer.from(hex, "hex"))
  )
    throw Error("Invalid signature");
  return JSON.parse(body);
}
export {
  verifyLiveEvent,
  verifySubscriptionWebhook,
  type SubscriptionEvent,
  verifyMerchantWebhook,
  type DisputeEvent,
  verifyAllMerchantEvents,
  type RefundEvent,
  verifyMerchantEvent,
  isReconciliation,
  type LiveEvent,
  type ReconciliationEvent,
} from "./live";
