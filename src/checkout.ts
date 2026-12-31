import type { operations } from "./merchant-api";
import { pageQuery, reference, requestKey, uuid } from "./merchant-input";

export type CheckoutInput =
  operations["createCheckoutSession"]["requestBody"]["content"]["application/json"];
export type CheckoutLink =
  operations["createCheckoutSession"]["responses"][200]["content"]["application/json"];
export type CheckoutSession =
  operations["getCheckoutSession"]["responses"][200]["content"]["application/json"];
export type CheckoutList = NonNullable<
  operations["listCheckoutSessions"]["parameters"]["query"]
>;
export type CheckoutPage =
  operations["listCheckoutSessions"]["responses"][200]["content"]["application/json"];
type Transport = <T>(
  path: string,
  body?: CheckoutInput | Record<string, never>,
  key?: string,
) => Promise<T>;
const path = "merchant/checkout-sessions";
function checked<T extends CheckoutSession>(row: T, canLink = false) {
  if (
    row?.environment !== "live" ||
    !uuid.test(row.id) ||
    !reference.test(row.reference) ||
    !["open", "submitted", "expired", "cancelled"].includes(row.status) ||
    !Number.isSafeInteger(row.amount) ||
    row.amount < 1 ||
    !["XOF", "EUR", "USD"].includes(row.currency) ||
    !(Date.parse(row.expiresAt) > Date.parse(row.createdAt)) ||
    (row.status === "submitted"
      ? !row.paymentId ||
        !uuid.test(row.paymentId) ||
        ![
          "pending",
          "checking",
          "unknown",
          "confirmed",
          "authorized",
          "unavailable",
          "rejected",
          "declined",
        ].includes(row.paymentStatus ?? "")
      : row.paymentId !== null || row.paymentStatus !== null)
  )
    throw Error("Invalid checkout session");
  if (!canLink && "url" in row) throw Error("Unexpected checkout link");
  return row;
}
export class CheckoutSessions {
  readonly #send: Transport;
  constructor(send: Transport) {
    this.#send = send;
  }
  async create(
    input: CheckoutInput,
    options?: { idempotencyKey?: string },
  ): Promise<CheckoutLink> {
    if (
      !reference.test(input.reference) ||
      !Number.isSafeInteger(input.amount) ||
      !["EUR", "USD", "XOF"].includes(input.currency) ||
      input.amount < (input.currency === "XOF" ? 1 : 50) ||
      input.amount > 10000000
    )
      throw Error("Invalid checkout");
    const key = requestKey(
      "checkout",
      input.reference,
      options?.idempotencyKey,
    );
    const { reference: ref, amount, currency } = input;
    const item = checked(
      await this.#send<CheckoutLink>(
        path,
        { reference: ref, amount, currency },
        key,
      ),
      true,
    );
    if (
      item.reference !== ref ||
      item.currency !== currency ||
      item.amount !== amount
    )
      throw Error("Unexpected checkout");
    if (item.url !== null) {
      const url = new URL(item.url);
      if (
        item.status !== "open" ||
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.pathname !== "/pay" ||
        url.search ||
        !url.hash.startsWith("#cs_live_" + item.id + ".") ||
        !/^[\w-]{43}$/.test(url.hash.split(".")[1] ?? "") ||
        url.hash.split(".").length !== 2
      )
        throw Error("Invalid checkout link");
    }
    return item;
  }
  async get(id: string) {
    return this.#one(id, false);
  }
  async cancel(id: string) {
    return this.#one(id, true);
  }
  async #one(id: string, cancel: boolean) {
    if (!uuid.test(id)) throw Error("Invalid checkout ID");
    const row = checked(
      await this.#send<CheckoutSession>(
        path + "/" + id + (cancel ? "/cancel" : ""),
        cancel ? {} : undefined,
      ),
    );
    if (
      row.id !== id ||
      (cancel && row.status !== "cancelled" && row.status !== "expired")
    )
      throw Error("Unexpected checkout");
    return row;
  }
  async list(query: CheckoutList = {}) {
    const page = await this.#send<CheckoutPage>(path + pageQuery(query));
    if (
      !Array.isArray(page?.data) ||
      (page.nextCursor !== null && !uuid.test(page.nextCursor))
    )
      throw Error("Invalid checkout page");
    for (const session of page.data) checked(session);
    return page;
  }
}
