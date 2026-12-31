import type { operations } from "./merchant-api";
import { uuid, pageQuery, reference } from "./merchant-input";

type Operation = operations["listRefundReconciliations"];
export type ReconciliationList = NonNullable<Operation["parameters"]["query"]>;
export type ReconciliationPage =
  Operation["responses"][200]["content"]["application/json"];
export type RefundReconciliation = ReconciliationPage["data"][number];
type Transport = <T>(path: string) => Promise<T>;
const path = "merchant/refund-reconciliations";
const currencies = ["XOF", "EUR", "USD"];
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const text = (s: unknown) => typeof s === "string" && s.length > 0;
const day = (s: string) =>
  /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s));

function checkEvidence(row: RefundReconciliation) {
  const { settlement: s, refund: r, creditNote: note, status, issues } = row;
  if (
    note !== null &&
    (!note ||
      !uuid.test(note.id) ||
      !uuid.test(note.invoiceId) ||
      !text(note.number) ||
      !text(note.invoiceNumber) ||
      !["before_payment", "after_payment"].includes(note.kind))
  )
    return false;
  if (r === null)
    return (
      status === "document_only" &&
      note?.id === row.id &&
      s === null &&
      !issues.length
    );
  if (
    !r ||
    r.id !== row.id ||
    !row.paymentId ||
    !text(r.reference) ||
    !reference.test(r.reference) ||
    ![
      "unknown",
      "pending",
      "accepted",
      "succeeded",
      "failed",
      "reversed",
    ].includes(r.status)
  )
    return false;
  if (s !== null) {
    if (
      !s ||
      !uuid.test(s.payoutId) ||
      !text(s.payout) ||
      !text(s.line) ||
      !day(s.date) ||
      !currencies.includes(s.currency) ||
      !positive(s.debit) ||
      !positive(s.declared) ||
      !Number.isSafeInteger(s.net) ||
      !Number.isSafeInteger(s.fee)
    )
      return false;
    const bank = s.bank;
    if (
      bank !== null &&
      (!bank ||
        !day(bank.date) ||
        typeof bank.manual !== "boolean" ||
        !positive(bank.amount) ||
        !currencies.includes(bank.currency) ||
        "entry" in bank)
    )
      return false;
  }
  // Conflicting amounts and states are evidence on a review row. Never
  // accept them on a response that certifies a completed reconciliation.
  const confirmed = r.status === "accepted" || r.status === "succeeded";
  switch (status) {
    case "review":
      return issues.length > 0;
    case "failed":
    case "reversed":
      return r.status === status && s === null && !issues.length;
    case "awaiting_provider":
      return (
        (r.status === "unknown" || r.status === "pending") &&
        s === null &&
        !issues.length
      );
    case "awaiting_statement":
      return confirmed && s === null && !issues.length;
    case "awaiting_bank":
    case "matched":
      if (
        !s ||
        !confirmed ||
        s.currency !== row.currency ||
        s.debit !== row.amount ||
        s.declared !== s.net ||
        s.fee !== 0
      )
        return false;
      if (status === "awaiting_bank")
        return (
          s.bank === null &&
          issues.length === 1 &&
          issues[0] === "missing_credit"
        );
      return (
        !issues.length &&
        s.bank?.amount === s.net &&
        s.bank.currency === s.currency
      );
    default:
      return false;
  }
}

export class Reconciliation {
  readonly #send: Transport;
  constructor(send: Transport) {
    this.#send = send;
  }
  /** One row per refund attempt, or one row per credit note without a refund. */
  async list(query: ReconciliationList = {}): Promise<ReconciliationPage> {
    const {
      limit = 20,
      after,
      paymentId,
      refundId,
      invoiceId,
      creditNoteId,
    } = query;
    if (limit > 20) throw Error("Invalid reconciliation limit");
    const params = new URLSearchParams(pageQuery({ limit, after, paymentId }));
    for (const [field, value] of Object.entries({
      refundId,
      invoiceId,
      creditNoteId,
    })) {
      if (value === undefined) continue;
      if (!uuid.test(value)) throw Error("Invalid reconciliation filter");
      params.set(field, value);
    }
    const page = await this.#send<ReconciliationPage>(path + "?" + params);
    if (
      !Array.isArray(page?.data) ||
      page.data.length > limit ||
      (page.nextCursor !== null &&
        (!uuid.test(page.nextCursor) ||
          page.nextCursor !== page.data.at(-1)?.id ||
          page.nextCursor === after))
    )
      throw Error("Invalid reconciliation page");
    const seen = new Set<string>();
    for (const row of page.data) {
      if (
        !row ||
        !uuid.test(row.id) ||
        seen.has(row.id) ||
        row.id === after ||
        !positive(row.amount) ||
        !currencies.includes(row.currency) ||
        !text(row.provider) ||
        !Number.isFinite(Date.parse(row.createdAt)) ||
        (row.paymentId !== null && !uuid.test(row.paymentId)) ||
        (row.orderId !== null && !text(row.orderId)) ||
        !Array.isArray(row.issues) ||
        !row.issues.every(
          (i) => typeof i === "string" && /^[a-z_]{1,64}$/.test(i),
        ) ||
        !checkEvidence(row)
      )
        throw Error("Invalid reconciliation");
      if (
        (paymentId && row.paymentId !== paymentId.toLowerCase()) ||
        (refundId && row.refund?.id !== refundId.toLowerCase()) ||
        (invoiceId && row.creditNote?.invoiceId !== invoiceId.toLowerCase()) ||
        (creditNoteId && row.creditNote?.id !== creditNoteId.toLowerCase())
      )
        throw Error("Unexpected reconciliation");
      seen.add(row.id);
    }
    return page;
  }
  /** Returns null if the refund is absent from this merchant's accessible history. */
  async get(refundId: string): Promise<RefundReconciliation | null> {
    if (!uuid.test(refundId)) throw Error("Invalid refund ID");
    const page = await this.list({ refundId, limit: 1 });
    if (page.nextCursor !== null) throw Error("Unexpected reconciliation");
    return page.data[0] ?? null;
  }
}
