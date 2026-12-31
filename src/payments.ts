import { pageQuery, requestKey, reference, uuid } from "./merchant-input";
import type { operations } from "./merchant-api";

export type PaymentInput =
  operations["createPayment"]["requestBody"]["content"]["application/json"];
export type Payment =
  operations["createPayment"]["responses"][200]["content"]["application/json"];
export type PaymentList = NonNullable<
  operations["listPayments"]["parameters"]["query"]
>;
export type PaymentPage =
  operations["listPayments"]["responses"][200]["content"]["application/json"];
type Transport = <T>(
  path: string,
  body?: PaymentInput,
  key?: string,
) => Promise<T>;
const path = "merchant/payments";
function checked(p: Payment, action = false) {
  if (
    p?.environment !== "live" ||
    !uuid.test(p.id) ||
    !reference.test(p.reference) ||
    !Number.isSafeInteger(p.amount) ||
    p.amount < 1 ||
    !["XOF", "EUR", "USD"].includes(p.currency) ||
    ![
      "pending",
      "confirmed",
      "authorized",
      "unknown",
      "checking",
      "unavailable",
      "rejected",
      "declined",
    ].includes(p.status)
  )
    throw Error("Invalid live payment");
  if (p.nextAction) {
    const a = p.nextAction;
    if (
      !action ||
      p.status !== "pending" ||
      a.paymentMethod !== p.paymentMethod ||
      !["redirect", "ussd"].includes(a.type)
    )
      throw Error("Unexpected payment action");
    if (a.type === "redirect") {
      if (!URL.canParse(a.url)) throw Error("Invalid payment link");
      const url = new URL(a.url);
      if (url.protocol !== "https:" || url.username || url.password)
        throw Error("Invalid payment link");
    }
  }
  return p;
}
export class Payments {
  readonly #send: Transport;
  constructor(send: Transport) {
    this.#send = send;
  }
  /** Reuse the order reference on retry. An explicit key must remain stable. */
  async create(
    input: PaymentInput,
    options?: { idempotencyKey?: string },
  ): Promise<Payment> {
    if (
      !reference.test(input.reference) ||
      !Number.isSafeInteger(input.amount) ||
      input.amount < 1
    )
      throw Error("Invalid payment");
    const key = requestKey("payment", input.reference, options?.idempotencyKey);
    const payment = checked(await this.#send<Payment>(path, input, key), true);
    if (
      payment.reference !== input.reference ||
      payment.amount !== input.amount ||
      payment.currency !== input.currency ||
      payment.paymentMethod !== input.paymentMethod
    )
      throw Error("Unexpected payment");
    return payment;
  }
  async get(id: string): Promise<Payment> {
    if (!uuid.test(id)) throw Error("Invalid payment ID");
    const payment = checked(await this.#send<Payment>(path + "/" + id));
    if (payment.id !== id) throw Error("Unexpected payment");
    return payment;
  }
  async list(options: PaymentList = {}): Promise<PaymentPage> {
    const page = await this.#send<PaymentPage>(path + pageQuery(options));
    if (
      !Array.isArray(page?.data) ||
      (page.nextCursor !== null && !uuid.test(page.nextCursor))
    )
      throw Error("Invalid payment page");
    for (const payment of page.data) checked(payment);
    return page;
  }
}
