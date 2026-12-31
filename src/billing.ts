import {
  check,
  validateBasket,
  validateCredit,
  validateRule,
  validateNote,
  validatePreview,
  type CreditNoteInput,
  type RefundCreditInput,
  type CreditNote,
  type Basket,
  type InvoicePreview,
  type TaxRuleInput,
} from "./fiscal";
export type * from "./fiscal";
import type { operations } from "./merchant-api";
import { checkLink } from "./subscriptions";
import { uuid, pageQuery, reference, requestKey } from "./merchant-input";

type Command =
  operations["billingCommand"]["requestBody"]["content"]["application/json"];
type Result =
  operations["billingCommand"]["responses"][200]["content"]["application/json"];
type Input<K extends Command["action"]> = Extract<
  Command,
  { action: K }
>["input"];
export type Catalog =
  operations["billingCatalog"]["responses"][200]["content"]["application/json"];
export type CatalogQuery = NonNullable<
  operations["billingCatalog"]["parameters"]["query"]
>;
export type BillingProduct = Catalog["products"][number];
export type BillingPlan = Catalog["plans"][number];
export type BillingAgreement = Catalog["agreements"][number];
export type BillingLink = Extract<Result, { action: "enroll" }>;
export type PriceQuote = Extract<Result, { action: "quote" }>["quote"];
export type ProductInput = Input<"product">;
export type PlanInput = Input<"plan">;
export type Enrollment = Input<"enroll">;
export type QuoteInput = Input<"quote">;
export type InvoiceList = NonNullable<
  operations["listInvoices"]["parameters"]["query"]
>;
export type InvoicePage =
  operations["listInvoices"]["responses"][200]["content"]["application/json"];
export type Invoice = InvoicePage["data"][number];
export type InvoiceDetail =
  operations["getInvoice"]["responses"][200]["content"]["application/json"];
type Document =
  operations["downloadInvoice"]["responses"][200]["content"]["application/json"];
type Options = { idempotencyKey?: string };
type Transport = <T>(
  path: string,
  body?: Command | Basket,
  key?: string,
) => Promise<T>;
const path = "merchant/billing";
const invoices = path + "/invoices";
const states = [
  "open",
  "processing",
  "overdue",
  "review",
  "authorized",
  "paid",
  "void",
];
function item(p: ProductInput) {
  check(p?.name?.trim() && /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,47}$/.test(p.code));
}
function price(p: PlanInput) {
  item(p);
  check(
    uuid.test(p.productId) &&
      ["EUR", "USD", "XOF"].includes(p.currency) &&
      ["once", "week", "month", "year"].includes(p.cadence),
  );
  check(
    Number.isSafeInteger(p.amount) &&
      p.amount >= (p.currency === "XOF" ? 1 : 50) &&
      p.amount <= 10000000,
  );
  check(
    Number.isSafeInteger(p.taxBps) &&
      p.taxBps >= 0 &&
      p.taxBps <= 10000 &&
      Number.isSafeInteger(p.trialDays) &&
      p.trialDays >= 0 &&
      p.trialDays <= (p.cadence === "once" ? 0 : 365),
  );
}
function invoice(i: Invoice) {
  if (i?.breakdown) {
    validatePreview(i.breakdown);
    check(
      i.currency === i.breakdown.currency &&
        i.total === i.breakdown.total &&
        i.tax === i.breakdown.tax,
    );
  }
  if (i?.credited !== undefined || i?.balance !== undefined)
    check(
      i.credited !== undefined &&
        i.balance !== undefined &&
        Number.isSafeInteger(i.credited) &&
        Number.isSafeInteger(i.balance) &&
        i.credited > 0 &&
        i.balance >= 0 &&
        i.credited + i.balance === i.total,
    );
  check(
    i &&
      uuid.test(i.id) &&
      uuid.test(i.subscriptionId) &&
      states.includes(i.status) &&
      /^INV-\d{4}-\d{6,}$/.test(i.number),
  );
  check(
    ["USD", "EUR", "XOF"].includes(i.currency) &&
      [i.net, i.total, i.tax, i.amount, i.adjustment, i.taxBps].every(
        Number.isSafeInteger,
      ) &&
      i.net >= 0 &&
      i.tax >= 0 &&
      i.total > 0 &&
      i.net + i.tax === i.total &&
      i.amount + i.adjustment === i.total,
  );
}
export class Billing {
  readonly #send: Transport;
  constructor(send: Transport) {
    this.#send = send;
  }
  async catalog(query: CatalogQuery = {}) {
    const r = await this.#send<Catalog>(path + pageQuery(query));
    check(
      r &&
        Array.isArray(r.plans) &&
        Array.isArray(r.products) &&
        Array.isArray(r.agreements) &&
        (r.nextCursor === null || uuid.test(r.nextCursor)),
    );
    for (const rule of r.taxRules ?? []) {
      validateRule(rule);
      check(uuid.test(rule.id));
    }
    for (const p of r.plans) {
      price(p);
      check(uuid.test(p.id));
    }
    for (const p of r.products) {
      item(p);
      check(uuid.test(p.id));
    }
    for (const a of r.agreements)
      check(
        uuid.test(a.id) &&
          uuid.test(a.planId) &&
          reference.test(a.reference) &&
          (!query.reference || query.reference === a.reference),
      );
    return r;
  }
  async #write(c: Command, ref: string, options?: Options) {
    const key = requestKey(
      "billing",
      c.action + ":" + ref,
      options?.idempotencyKey,
    );
    const result = await this.#send<Result>(path, c, key);
    check(result?.action === c.action);
    return result;
  }
  async createProduct(input: ProductInput, options?: Options) {
    item(input);
    const r = await this.#write(
      { action: "product", input },
      input.code,
      options,
    );
    check(
      r.action === "product" &&
        uuid.test(r.product.id) &&
        r.product.code === input.code &&
        r.product.name === input.name.trim(),
    );
    return r.product;
  }
  async createPlan(input: PlanInput, options?: Options) {
    price(input);
    const r = await this.#write({ action: "plan", input }, input.code, options);
    check(r.action === "plan" && uuid.test(r.plan.id));
    price(r.plan);
    for (const k of Object.keys(input) as (keyof PlanInput)[])
      check(r.plan[k] === (k === "name" ? input.name.trim() : input[k]));
    return r.plan;
  }
  async archive(input: Input<"archive">, options?: Options) {
    check(uuid.test(input.id) && ["product", "plan"].includes(input.kind));
    const r = await this.#write(
      { action: "archive", input },
      input.kind + ":" + input.id,
      options,
    );
    check(r.action === "archive" && r.id === input.id);
    return r.id;
  }
  async enroll(input: Enrollment, options?: Options): Promise<BillingLink> {
    check(
      uuid.test(input.planId) &&
        reference.test(input.reference) &&
        input.customer?.name?.trim() &&
        input.customer.address?.trim(),
    );
    check(
      input.provider === "jeko"
        ? ["mtn", "orange", "moov", "wave", "djamo"].includes(input.method)
        : ["stripe", "adyen"].includes(input.provider) &&
            input.method === "hosted",
    );
    check(
      input.customer.notify
        ? !!input.customer.email !== !!input.customer.phone
        : !input.customer.email && !input.customer.phone,
    );
    check(
      input.cycles === undefined ||
        (Number.isSafeInteger(input.cycles) &&
          input.cycles >= 2 &&
          input.cycles <= 600),
    );
    if (input.basket) {
      validateBasket(input.basket);
      check(input.planId === input.basket.lines[0].planId);
    }
    const r = await this.#write(
      { action: "enroll", input },
      input.reference,
      options,
    );
    check(
      r.action === "enroll" &&
        uuid.test(r.id) &&
        r.reference === input.reference &&
        Number.isSafeInteger(r.revision),
    );
    checkLink(r);
    return r;
  }
  async quote(input: QuoteInput, options?: Options) {
    check(
      uuid.test(input.subscriptionId) &&
        uuid.test(input.planId) &&
        Number.isSafeInteger(input.revision) &&
        input.revision > 0 &&
        ["prorate", "next_cycle"].includes(input.mode),
    );
    const r = await this.#write(
      { action: "quote", input },
      [input.subscriptionId, input.revision, input.planId, input.mode].join(
        ":",
      ),
      options,
    );
    check(r.action === "quote");
    const q = r.quote;
    check(
      uuid.test(q.id) &&
        q.subscriptionId === input.subscriptionId &&
        q.planId === input.planId &&
        q.mode === input.mode &&
        q.revision === input.revision &&
        [q.amount, q.adjustment, q.total].every(Number.isSafeInteger) &&
        q.total === q.amount + q.adjustment &&
        q.total > 0 &&
        Number.isFinite(Date.parse(q.expiresAt)),
    );
    return q;
  }
  async listInvoices(query: InvoiceList = {}) {
    let suffix = pageQuery(query);
    if (query.status !== undefined) {
      check(states.includes(query.status));
      suffix += (suffix ? "&" : "?") + "status=" + query.status;
    }
    const r = await this.#send<InvoicePage>(invoices + suffix);
    check(
      Array.isArray(r.data) &&
        (r.nextCursor === null || uuid.test(r.nextCursor)),
    );
    for (const i of r.data) {
      invoice(i);
      check(
        (!query.status || i.status === query.status) &&
          (!query.reference || i.reference === query.reference),
      );
    }
    return r;
  }
  async getInvoice(id: string) {
    check(uuid.test(id));
    const r = await this.#send<InvoiceDetail>(invoices + "/" + id);
    invoice(r.invoice);
    check(r.invoice.id === id && Array.isArray(r.reminders));
    if (r.creditNotes !== undefined) {
      check(Array.isArray(r.creditNotes) && Array.isArray(r.lines));
      for (const n of r.creditNotes) {
        validateNote(n, id);
        check(
          n.currency === r.invoice.currency &&
            n.invoiceNumber === r.invoice.number &&
            (!n.refunds ||
              n.refunds.every(
                (x) =>
                  x.paymentId === r.invoice.paymentId &&
                  x.provider === r.invoice.provider,
              )),
        );
      }
      check(
        r.creditNotes.reduce((s, n) => s + n.total, 0) ===
          (r.invoice.credited ?? 0),
      );
      check(
        r.lines.reduce((s, l) => s + l.remaining, 0) ===
          (r.invoice.balance ?? r.invoice.total),
      );
    }
    return r;
  }
  async publishTaxRule(input: TaxRuleInput, options?: Options) {
    validateRule(input);
    const r = await this.#write(
      { action: "tax", input },
      [input.country, input.category, input.version].join(":"),
      options,
    );
    check(r.action === "tax" && uuid.test(r.rule.id));
    validateRule(r.rule);
    const a = r.rule;
    check(
      a.country === input.country &&
        a.category === input.category &&
        a.version === input.version + 1 &&
        a.taxBps === input.taxBps &&
        a.treatment === input.treatment &&
        a.enabled === input.enabled &&
        a.label === input.label.trim() &&
        a.basis === input.basis?.trim(),
    );
    return a;
  }
  async previewInvoice(basket: Basket) {
    validateBasket(basket);
    const r = await this.#send<InvoicePreview>(path + "/preview", basket);
    validatePreview(r, basket);
    return r;
  }
  async issueCreditNote(input: CreditNoteInput, options?: Options) {
    validateCredit(input);
    const r = await this.#write(
      { action: "credit", input },
      input.invoiceId + ":" + input.expectedCredited,
      options,
    );
    check(r.action === "credit");
    const n = r.creditNote;
    validateNote(n, input.invoiceId);
    if (input.refund) check(n.refunds?.length);
    check(
      n.kind === input.kind &&
        n.reason === input.reason.trim() &&
        n.lines.length === input.lines.length,
    );
    for (const line of input.lines)
      check(n.lines.find((x) => x.line === line.line)?.total === line.amount);
    return n;
  }
  /** Refund a previously issued post-payment note. Bind each explicit retry to the last failed or reversed attempt. */
  async refundCreditNote(input: RefundCreditInput, options?: Options) {
    const { invoiceId, noteId, currency, expectedAmount, retryOf } = input;
    check(
      uuid.test(invoiceId) &&
        uuid.test(noteId) &&
        (retryOf === undefined || uuid.test(retryOf)) &&
        ["EUR", "USD", "XOF"].includes(currency) &&
        Number.isSafeInteger(expectedAmount) &&
        expectedAmount > 0 &&
        expectedAmount <= 10000000,
    );
    const r = await this.#write(
      {
        action: "refundCredit",
        input: { invoiceId, noteId, currency, expectedAmount, retryOf },
      },
      noteId + ":" + (retryOf ?? "first"),
      options,
    );
    check(r.action === "refundCredit");
    const n = r.creditNote;
    validateNote(n, invoiceId, noteId);
    check(
      n.refunds?.length &&
        n.currency === currency &&
        n.total === expectedAmount,
    );
    if (retryOf) check(n.refunds.slice(0, -1).some((a) => a.id === retryOf));
    return n;
  }
  async getCreditNote(invoiceId: string, noteId: string) {
    check(uuid.test(invoiceId) && uuid.test(noteId));
    const n = await this.#send<CreditNote>(
      invoices + "/" + invoiceId + "/credit-notes/" + noteId,
    );
    validateNote(n, invoiceId, noteId);
    return n;
  }
  async downloadCreditNote(invoiceId: string, noteId: string) {
    check(uuid.test(invoiceId) && uuid.test(noteId));
    return this.#pdf(
      invoices + "/" + invoiceId + "/credit-notes/" + noteId,
      "CN",
    );
  }
  async downloadInvoice(id: string) {
    check(uuid.test(id));
    return this.#pdf(invoices + "/" + id, "INV");
  }
  async #pdf(resource: string, prefix: "CN" | "INV") {
    const r = await this.#send<Document>(resource + "/pdf");
    check(
      r.contentType === "application/pdf" &&
        r.filename.startsWith(prefix + "-") &&
        /^(?:INV|CN)-\d{4}-\d{6,}\.pdf$/.test(r.filename) &&
        typeof r.base64 === "string" &&
        r.base64.length < 2000000,
    );
    const bytes = Buffer.from(r.base64, "base64");
    check(
      bytes.subarray(0, 5).toString() === "%PDF-" &&
        bytes.toString("base64") === r.base64,
    );
    return { filename: r.filename, bytes };
  }
}
