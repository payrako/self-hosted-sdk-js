import { checked as checkRefund } from "./refunds";
import type { operations } from "./merchant-api";
import { uuid } from "./merchant-input";

type Command =
  operations["billingCommand"]["requestBody"]["content"]["application/json"];
type Result =
  operations["billingCommand"]["responses"][200]["content"]["application/json"];
export type TaxRuleInput = Extract<Command, { action: "tax" }>["input"];
export type TaxRule = Extract<Result, { action: "tax" }>["rule"];
export type RefundCreditInput = Extract<
  Command,
  { action: "refundCredit" }
>["input"];
export type CreditNoteInput = Extract<Command, { action: "credit" }>["input"];
export type CreditNote = Extract<Result, { action: "credit" }>["creditNote"];
export type Basket =
  operations["previewInvoice"]["requestBody"]["content"]["application/json"];
export type InvoicePreview =
  operations["previewInvoice"]["responses"][200]["content"]["application/json"];
export type InvoiceLine = InvoicePreview["lines"][number];

export function check(value: unknown): asserts value {
  if (!value) throw Error("Invalid billing data");
}
const bounded = (n: number, min = 0, max = 10000000) =>
  Number.isSafeInteger(n) && n >= min && n <= max;
function location(country: string, category: string) {
  check(/^[A-Z]{2}$/.test(country) && /^[a-z][a-z0-9_-]{0,31}$/.test(category));
}
export function validateRule(r: TaxRuleInput) {
  location(r.country, r.category);
  check(
    bounded(r.version, 0, 2147483646) &&
      bounded(r.taxBps, 0, 10000) &&
      typeof r.enabled === "boolean" &&
      r.label?.trim() &&
      r.label.length <= 32,
  );
  check(
    r.treatment === "taxable" ||
      (["exempt", "reverse_charge"].includes(r.treatment) &&
        r.taxBps === 0 &&
        r.basis?.trim()),
  );
}
export function validateBasket(b: Basket) {
  check(Array.isArray(b?.lines) && bounded(b.lines.length, 1, 20));
  for (const l of b.lines) {
    location(b.country, l.category);
    check(
      uuid.test(l.planId) &&
        bounded(l.quantity, 1, 10000) &&
        bounded(l.version, 1, 2147483647) &&
        ["inclusive", "exclusive"].includes(l.pricing),
    );
  }
}
export function validateCredit(c: CreditNoteInput) {
  check(
    uuid.test(c?.invoiceId) &&
      ["before_payment", "after_payment"].includes(c.kind) &&
      bounded(c.expectedCredited) &&
      c.reason?.trim() &&
      c.reason.length <= 120,
  );
  check(
    c.refund === undefined || (c.refund === true && c.kind === "after_payment"),
  );
  check(!c.closeAgreement || c.kind === "before_payment");
  check(
    Array.isArray(c.lines) &&
      bounded(c.lines.length, 1, 20) &&
      new Set(c.lines.map((l) => l.line)).size === c.lines.length,
  );
  for (const l of c.lines)
    check(bounded(l.line, 1, 20) && bounded(l.amount, 1));
}
export function reconcile(d: InvoicePreview | CreditNote) {
  check(
    ["EUR", "USD", "XOF"].includes(d.currency) &&
      Array.isArray(d.lines) &&
      bounded(d.lines.length, 1, 20),
  );
  let net = 0,
    tax = 0;
  const seen = new Set<number>();
  for (const row of d.lines) {
    check(
      bounded(row.line, 1, 20) &&
        !seen.has(row.line) &&
        bounded(row.net) &&
        bounded(row.tax) &&
        bounded(row.total, 1) &&
        row.total === row.tax + row.net,
    );
    seen.add(row.line);
    net += row.net;
    tax += row.tax;
  }
  check(
    d.net === net &&
      d.tax === tax &&
      net + tax === d.total &&
      bounded(d.total, 1),
  );
}
export function validatePreview(p: InvoicePreview, b?: Basket) {
  reconcile(p);
  check(/^[A-Z]{2}$/.test(p.country));
  if (b) check(p.country === b.country && p.lines.length === b.lines.length);
  p.lines.forEach((l, i) => {
    const r = l.rule;
    check(
      r &&
        uuid.test(r.id) &&
        r.enabled &&
        r.country === p.country &&
        r.taxBps === l.taxBps &&
        l.line === i + 1 &&
        uuid.test(l.planId ?? ""),
    );
    validateRule(r);
    check(
      bounded(l.unitAmount, 1) &&
        bounded(l.quantity, 1, 10000) &&
        ["inclusive", "exclusive"].includes(l.pricing),
    );
    check(
      l.unitAmount * l.quantity ===
        (l.pricing === "inclusive" ? l.total : l.net),
    );
    const asked = b?.lines[i];
    if (asked)
      check(
        asked.quantity === l.quantity &&
          l.planId === asked.planId &&
          l.pricing === asked.pricing &&
          r.category === asked.category &&
          r.version === asked.version,
      );
  });
}
export function validateNote(n: CreditNote, id: string, noteId?: string) {
  check(
    n &&
      uuid.test(n.id) &&
      n.invoiceId === id &&
      (!noteId || noteId === n.id) &&
      /^CN-\d{4}-\d{6,}$/.test(n.number) &&
      /^INV-\d{4}-\d{6,}$/.test(n.invoiceNumber),
  );
  check(
    ["before_payment", "after_payment"].includes(n.kind) &&
      n.reason?.trim() &&
      Number.isFinite(Date.parse(n.issuedAt)),
  );
  reconcile(n);
  if (n.refunds !== undefined) {
    const attempts = n.refunds;
    check(
      n.kind === "after_payment" &&
        Array.isArray(attempts) &&
        bounded(attempts.length, 1, 10),
    );
    const ids = new Set<string>();
    for (const [i, r] of attempts.entries()) {
      checkRefund(r);
      check(
        !ids.has(r.id) &&
          r.creditNoteId === n.id &&
          r.currency === n.currency &&
          r.amount === n.total &&
          r.paymentId === attempts[0].paymentId &&
          r.provider === attempts[0].provider &&
          (i === attempts.length - 1 ||
            r.status === "failed" ||
            r.status === "reversed"),
      );
      ids.add(r.id);
    }
  }
}
