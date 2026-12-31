import type { operations } from "./merchant-api";
import { pageQuery, requestKey, reference, uuid } from "./merchant-input";
export type RefundInput =
  operations["createRefund"]["requestBody"]["content"]["application/json"];
export type Refund =
  operations["getRefund"]["responses"][200]["content"]["application/json"];
export type RefundPage =
  operations["listRefunds"]["responses"][200]["content"]["application/json"];
export type RefundList = NonNullable<
  operations["listRefunds"]["parameters"]["query"]
>;
export type RefundBalance =
  operations["getRefundBalance"]["responses"][200]["content"]["application/json"];
type Transport = <T>(
  path: string,
  body?: RefundInput,
  key?: string,
) => Promise<T>;
const path = "merchant/refunds";
const currencies = ["XOF", "USD", "EUR"];
const reasons = ["duplicate", "requested_by_customer"];
export function validRefund(
  data: Pick<
    Refund,
    | "id"
    | "creditNoteId"
    | "paymentId"
    | "reference"
    | "amount"
    | "currency"
    | "status"
    | "provider"
    | "revision"
  >,
) {
  return (
    !!data &&
    uuid.test(data.id) &&
    (data.creditNoteId === undefined || uuid.test(data.creditNoteId)) &&
    uuid.test(data.paymentId) &&
    typeof data.reference === "string" &&
    reference.test(data.reference) &&
    currencies.includes(data.currency) &&
    Number.isSafeInteger(data.amount) &&
    data.amount > 0 &&
    !!data.provider &&
    typeof data.provider === "string" &&
    Number.isSafeInteger(data.revision) &&
    data.revision > 0 &&
    [
      "unknown",
      "pending",
      "accepted",
      "succeeded",
      "failed",
      "reversed",
    ].includes(data.status)
  );
}
export function checked(item: Refund) {
  if (
    !validRefund(item) ||
    item.environment !== "live" ||
    !reasons.includes(item.reason) ||
    !(Date.parse(item.createdAt) <= Date.parse(item.updatedAt))
  )
    throw Error("Invalid refund");
  return item;
}
export class Refunds {
  readonly #send: Transport;
  constructor(send: Transport) {
    this.#send = send;
  }
  /** Use a distinct durable return reference per intent. Omit amount for the full available remainder. */
  async create(
    input: RefundInput,
    options?: { idempotencyKey?: string },
  ): Promise<Refund> {
    const { paymentId, amount, currency, reference: ref, reason } = input;
    if (
      !uuid.test(paymentId) ||
      typeof ref !== "string" ||
      !reference.test(ref) ||
      !currencies.includes(currency) ||
      !reasons.includes(reason) ||
      (amount !== undefined &&
        (!Number.isSafeInteger(amount) || amount <= 0 || amount > 10000000))
    )
      throw Error("Invalid refund request");
    const key = requestKey("refund", ref, options?.idempotencyKey);
    const row = checked(
      await this.#send<Refund>(
        path,
        { paymentId, amount, currency, reason, reference: ref },
        key,
      ),
    );
    if (
      row.paymentId !== paymentId ||
      row.reference !== ref ||
      row.currency !== currency ||
      row.reason !== reason ||
      (amount !== undefined && amount !== row.amount)
    )
      throw Error("Unexpected refund");
    return row;
  }
  async get(id: string) {
    if (!uuid.test(id)) throw Error("Invalid refund ID");
    const item = checked(await this.#send<Refund>(path + "/" + id));
    if (item.id !== id) throw Error("Unexpected refund");
    return item;
  }
  async list(query: RefundList = {}) {
    const page = await this.#send<RefundPage>(path + pageQuery(query));
    if (
      !Array.isArray(page?.data) ||
      (page.nextCursor !== null && !uuid.test(page.nextCursor))
    )
      throw Error("Invalid refund page");
    for (const row of page.data) {
      checked(row);
      if (
        (query.paymentId && query.paymentId !== row.paymentId) ||
        (query.reference && row.reference !== query.reference)
      )
        throw Error("Unexpected refund");
    }
    return page;
  }
  async balance(paymentId: string) {
    if (!uuid.test(paymentId)) throw Error("Invalid payment ID");
    const b = await this.#send<RefundBalance>(
      "merchant/payments/" + paymentId + "/refund-balance",
    );
    if (
      b?.paymentId !== paymentId ||
      !currencies.includes(b.currency) ||
      !reference.test(b.orderId) ||
      !b.provider ||
      ![b.amount, b.refunded, b.reserved, b.remaining].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) ||
      b.amount < 1 ||
      b.remaining + b.refunded + b.reserved !== b.amount ||
      !(
        b.blocked === null ||
        [
          "unsupported",
          "unconfirmed",
          "review",
          "pending",
          "complete",
          "disconnected",
          "capture_required",
          "disabled",
        ].includes(b.blocked)
      )
    )
      throw Error("Invalid refund balance");
    return b;
  }
}
