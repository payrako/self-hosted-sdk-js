import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { Payrako, PayrakoError } from "../dist/index.js";
const apiKey =
  "prk_live_" +
  randomBytes(4).toString("hex") +
  "_" +
  randomBytes(32).toString("base64url");
const baseUrl = "https://api.example.org";
const input = {
  reference: "order-100",
  amount: 100,
  currency: "XOF",
  paymentMethod: "wave",
  customer: { phone: "+2250700000000" },
};
const { customer, ...order } = input;
const payment = {
  ...order,
  id: randomUUID(),
  environment: "live",
  provider: "jeko",
  status: "pending",
  createdAt: new Date().toISOString(),
};
const client = new Payrako({ apiKey, baseUrl });
test("live keys require explicit HTTPS, cannot address sandbox endpoints, and are never serialized", async (t) => {
  const spy = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected network");
  });
  for (const url of [
    undefined,
    "http://127.0.0.1:4600",
    "https://x@y.test",
    "https://api.test/path",
  ])
    assert.throws(() => new Payrako({ apiKey, baseUrl: url }));
  assert(!JSON.stringify(client).includes(apiKey));
  await assert.rejects(client.capabilities(), /live key/);
  await assert.rejects(
    new Payrako({ apiKey: "sandbox" }).payments.create(input),
    /live key/,
  );
  await assert.rejects(client.payments.get("../auth"));
  await assert.rejects(client.payments.list({ limit: 1000 }));
  assert.equal(spy.mock.callCount(), 0);
});
test("stable retries, explicit keys and paginated reads go to the merchant contract", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, ...init });
    return Response.json(
      url.includes("?") ? { data: [payment], nextCursor: null } : payment,
    );
  });
  for (let i = 0; i < 2; i++) await client.payments.create(input);
  await client.payments.create(input, { idempotencyKey: "stable-1234" });
  await client.payments.get(payment.id);
  await client.payments.list({
    reference: input.reference,
    limit: 1,
    after: payment.id,
  });
  assert.equal(
    calls[0].headers["Idempotency-Key"],
    calls[1].headers["Idempotency-Key"],
  );
  assert.equal(calls[2].headers["Idempotency-Key"], "stable-1234");
  assert.deepEqual(JSON.parse(calls[0].body), input);
  assert.equal(calls[3].url, baseUrl + "/v1/merchant/payments/" + payment.id);
  assert.equal(
    calls[4].url,
    baseUrl +
      "/v1/merchant/payments?limit=1&after=" +
      payment.id +
      "&reference=order-100",
  );
  for (const c of calls) {
    assert.equal(c.headers.Authorization, "Bearer " + apiKey);
    assert.equal(c.redirect, "error");
  }
});
test("no automatic retries or acceptance of mismatched intents and unsafe links", async (t) => {
  const responses = [
    () => {
      throw Error("timeout");
    },
    () =>
      Response.json(
        { code: "idempotency_conflict", requestId: payment.id },
        { status: 409 },
      ),
    () => Response.json({ ...payment, amount: 12 }),
    () =>
      Response.json({
        ...payment,
        nextAction: {
          type: "redirect",
          paymentMethod: "wave",
          url: "http://example.org",
        },
      }),
  ];
  const spy = t.mock.method(globalThis, "fetch", async () =>
    responses.shift()(),
  );
  await assert.rejects(client.payments.create(input), /timeout/);
  assert.equal(spy.mock.callCount(), 1);
  await assert.rejects(
    client.payments.create(input),
    (e) =>
      e instanceof PayrakoError &&
      e.status === 409 &&
      e.code === "idempotency_conflict",
  );
  await assert.rejects(client.payments.create(input), /Unexpected payment/);
  await assert.rejects(client.payments.create(input), /Invalid payment link/);
});
const checkoutId = randomUUID();
const session = {
  id: checkoutId,
  environment: "live",
  amount: 100,
  reference: order.reference,
  currency: "XOF",
  status: "open",
  createdAt: "2026-01-01T09:00:00Z",
  expiresAt: "2026-01-01T09:15:00Z",
  version: 2,
  paymentId: null,
  paymentStatus: null,
};
const url =
  "https://pay.example.org/pay#cs_live_" +
  checkoutId +
  "." +
  randomBytes(32).toString("base64url");
test("checkout issues a link and keeps a separate stable idempotency key", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, req) => {
    calls.push({ path, ...req });
    return Response.json({ ...session, url });
  });
  for (let i = 0; i < 2; i++)
    assert.equal((await client.checkout.create(input)).url, url);
  assert.equal(calls[0].path, baseUrl + "/v1/merchant/checkout-sessions");
  assert.equal(
    calls[0].headers["Idempotency-Key"],
    calls[1].headers["Idempotency-Key"],
  );
  assert.match(calls[0].headers["Idempotency-Key"], /^checkout:/);
  assert.deepEqual(JSON.parse(calls[0].body), {
    amount: 100,
    reference: input.reference,
    currency: "XOF",
  });
  assert.equal(calls.length, 2);
});
test("checkout status, next page and cancellation never include the URL", async (t) => {
  t.mock.method(globalThis, "fetch", async (path, req) => {
    if (path.endsWith("/cancel")) {
      assert.equal(req.method, "POST");
      assert.deepEqual(JSON.parse(req.body), {});
      return Response.json({ ...session, status: "cancelled" });
    }
    assert.equal(req.method, "GET");
    if (path.includes("?")) {
      assert(path.endsWith("?limit=1&after=" + checkoutId));
      return Response.json({ data: [session], nextCursor: null });
    }
    return Response.json(session);
  });
  assert.deepEqual(await client.checkout.get(checkoutId), session);
  assert.deepEqual(
    (await client.checkout.list({ limit: 1, after: checkoutId })).data,
    [session],
  );
  assert.equal((await client.checkout.cancel(checkoutId)).status, "cancelled");
});
test("checkout fails closed on mixed credentials, malformed responses, redirects and unsafe inputs", async (t) => {
  const spy = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ...session, url: url.replace("https:", "http:") }),
  );
  await assert.rejects(
    new Payrako({ apiKey: "sandbox" }).checkout.create(input),
  );
  await assert.rejects(client.checkout.get("../auth"));
  await assert.rejects(client.checkout.cancel(""));
  await assert.rejects(client.checkout.create({ ...input, amount: 0 }));
  await assert.rejects(client.checkout.list({ limit: 60 }));
  assert.equal(spy.mock.callCount(), 0);
  await assert.rejects(client.checkout.get(checkoutId));
  await assert.rejects(client.checkout.create(input));
  assert.equal(spy.mock.callCount(), 2);
});

const refund = {
  environment: "live",
  id: randomUUID(),
  paymentId: randomUUID(),
  provider: "stripe",
  currency: "EUR",
  amount: 101,
  reference: "return-27",
  reason: "requested_by_customer",
  status: "succeeded",
  revision: 2,
  createdAt: "2026-08-12T16:00:00Z",
  updatedAt: "2026-08-12T16:00:01Z",
};
const requestRefund = {
  paymentId: refund.paymentId,
  reference: refund.reference,
  reason: refund.reason,
  currency: "EUR",
};
test("refund all remaining or explicit minor units, a stable key per return and no unknown properties", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    return Response.json(refund);
  });
  await client.refunds.create({ ...requestRefund, extra: "omit" });
  await client.refunds.create(requestRefund);
  await client.refunds.create(
    { ...requestRefund, amount: 101 },
    { idempotencyKey: "refund-27" },
  );
  assert.deepEqual(JSON.parse(calls[0].init.body), requestRefund);
  assert.equal(calls[0].url, baseUrl + "/v1/merchant/refunds");
  assert.equal(
    calls[0].init.headers["Idempotency-Key"],
    calls[1].init.headers["Idempotency-Key"],
  );
  assert.equal(calls[2].init.headers["Idempotency-Key"], "refund-27");
  assert.equal(JSON.parse(calls[2].init.body).amount, 101);
  for (const amount of [0, -2, 1.2, NaN, 10000001, null])
    await assert.rejects(client.refunds.create({ ...requestRefund, amount }));
  await assert.rejects(client.refunds.get("../payments"));
  await assert.rejects(
    client.refunds.create({ ...requestRefund, reference: undefined }),
  );
  await assert.rejects(client.refunds.list({ paymentId: "broken" }));
  assert.equal(calls.length, 3);
});
test("refund queries validate balance, identity, scope and amount", async (t) => {
  const balance = {
    paymentId: refund.paymentId,
    orderId: "order-100",
    amount: 201,
    refunded: 101,
    reserved: 0,
    remaining: 100,
    currency: "EUR",
    provider: "stripe",
    blocked: null,
  };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    return Response.json(
      url.endsWith("refund-balance")
        ? balance
        : url.includes("?")
          ? { data: [refund], nextCursor: null }
          : refund,
    );
  });
  assert.deepEqual(await client.refunds.get(refund.id), refund);
  assert.deepEqual(
    (await client.refunds.list({ paymentId: refund.paymentId, limit: 10 }))
      .data,
    [refund],
  );
  assert.equal(
    new URL(calls[1]).searchParams.get("paymentId"),
    refund.paymentId,
  );
  assert.deepEqual(await client.refunds.balance(refund.paymentId), balance);
  await assert.rejects(
    client.refunds.create({ ...requestRefund, amount: 103 }),
  );
  await assert.rejects(client.refunds.get(randomUUID()));
  balance.remaining++;
  await assert.rejects(client.refunds.balance(refund.paymentId));
  const demo = new Payrako({ apiKey: "prk_test_sample" });
  await assert.rejects(demo.refunds.create(requestRefund));
});
test("an ambiguous refund response never triggers a second write", async (t) => {
  const send = t.mock.method(globalThis, "fetch", async () => {
    throw Error("timeout");
  });
  await assert.rejects(client.refunds.create(requestRefund), /timeout/);
  assert.equal(send.mock.calls.length, 1);
});

test("dispute decisions use the exact revision and stable key, validate evidence and refuse mismatched replies", async (t) => {
  const id = randomUUID(),
    paymentId = randomUUID(),
    at = new Date().toISOString();
  const row = {
    id,
    paymentId,
    orderId: "order-26",
    amount: 101,
    currency: "EUR",
    environment: "live",
    status: "needs_response",
    provider: "stripe",
    funds: "withdrawn",
    dueAt: null,
    response: "none",
    decision: null,
    reason: "fraudulent",
    revision: 1,
    createdAt: at,
    updatedAt: at,
  };
  const options = {
    revision: 1,
    text: true,
    maxPdfBytes: 3145728,
    accept: true,
    strategies: [{ code: "evidence", satisfied: false, documents: [] }],
  };
  const revision = { ...row, at, source: "webhook" },
    next = {
      ...revision,
      revision: 2,
      response: "sent",
      decision: "defend",
      status: "under_review",
    };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/requirements")) return Response.json(options);
    if (url.endsWith("/respond"))
      return Response.json({ ...next, history: [next, revision] });
    if (url.includes("?"))
      return Response.json({ data: [row], nextCursor: null });
    return Response.json({ ...row, history: [revision] });
  });
  assert.equal(
    (
      await client.disputes.list({
        provider: "stripe",
        status: "needs_response",
        paymentId,
        limit: 2,
      })
    ).data[0].id,
    id,
  );
  assert.match(calls[0].url, /provider=stripe/);
  assert.equal((await client.disputes.get(id)).paymentId, paymentId);
  assert.deepEqual(await client.disputes.requirements(id), options);
  const packet = {
    action: "defend",
    reasonCode: "evidence",
    revision: 1,
    message: "Product delivered",
    documents: [
      {
        type: "uncategorized_file",
        content: Buffer.from("%PDF-1.5\n%%EOF").toString("base64"),
      },
    ],
    consent: true,
  };
  for (let i = 0; i < 2; i++)
    assert.equal((await client.disputes.respond(id, packet)).revision, 2);
  assert.deepEqual(JSON.parse(calls[3].init.body), packet);
  assert.equal(
    calls[3].init.headers["Idempotency-Key"],
    calls[4].init.headers["Idempotency-Key"],
  );
  for (const patch of [
    { consent: false },
    { action: "accept" },
    { revision: 0 },
    { documents: [{ type: "file", content: "wrong" }] },
  ])
    await assert.rejects(client.disputes.respond(id, { ...packet, ...patch }));
  await assert.rejects(client.disputes.get("../secrets"));
  await assert.rejects(client.disputes.list({ status: "bad" }));
  assert.equal(calls.length, 5);
  await assert.rejects(client.disputes.get(randomUUID()), /history/);
  await assert.rejects(
    client.disputes.list({ provider: "adyen" }),
    /Unexpected/,
  );
});

test("subscription SDK validates terms, consent, links and idempotent actions", async (t) => {
  const input = {
    reference: "gold-2026",
    amount: 199,
    currency: "EUR",
    provider: "stripe",
    method: "hosted",
    cadence: "month",
  };
  const id = randomUUID(),
    time = new Date().toISOString();
  const s = {
    ...input,
    id,
    createdAt: time,
    updatedAt: time,
    expiresAt: time,
    cycles: null,
    automatic: true,
    anchor: null,
    environment: "live",
    revision: 1,
    status: "pending",
    paid: 0,
    paymentId: null,
    nextDue: null,
    reason: null,
  };
  const calls = [];
  let url =
    "https://pay.example.org/pay#sub_live_" +
    id +
    "." +
    randomBytes(32).toString("base64url");
  const sdk = client.subscriptions;
  t.mock.method(globalThis, "fetch", async (path, req) => {
    calls.push(req);
    if (path.endsWith("/change"))
      return Response.json({
        ...s,
        revision: 2,
        status: "cancelled",
        history: [
          { revision: 2, status: "cancelled", at: time, source: "merchant" },
        ],
        payments: [],
      });
    if (req.method === "GET")
      return Response.json({ data: [s], nextCursor: null });
    return Response.json({ ...s, url });
  });
  for (const bad of [
    { amount: 1 },
    { cycles: 1 },
    { provider: "jeko" },
    { phone: "unwanted" },
    { currency: "XOF" },
  ])
    await assert.rejects(sdk.create({ ...input, ...bad }));
  await assert.rejects(sdk.pause(id, { revision: 1 }));
  await assert.rejects(sdk.list({ limit: 51 }));
  assert.equal(calls.length, 0);
  assert.equal((await sdk.create(input)).url, url);
  await sdk.create(input);
  assert.equal(
    calls[0].headers["Idempotency-Key"],
    calls[1].headers["Idempotency-Key"],
  );
  assert.equal((await sdk.list({ status: "pending" })).data[0].id, id);
  assert.equal(
    (await sdk.cancel(id, { revision: 1, consent: true })).status,
    "cancelled",
  );
  url = url.replace("https:", "http:");
  await assert.rejects(sdk.create(input));
});

test("billing: stable operation keys, contract and document validation", async (t) => {
  const id = randomUUID(),
    planId = randomUUID(),
    reference = "studio-plan",
    calls = [];
  const link = {
    action: "enroll",
    id,
    reference,
    revision: 1,
    status: "pending",
    url:
      "https://pay.example.org/pay#sub_live_" +
      id +
      "." +
      randomBytes(32).toString("base64url"),
  };
  const input = {
    provider: "stripe",
    method: "hosted",
    reference,
    planId,
    customer: { name: "Demo", address: "Demo address" },
  };
  const i = {
    id: randomUUID(),
    subscriptionId: id,
    reference,
    number: "INV-2026-000001",
    status: "open",
    currency: "EUR",
    amount: 249,
    adjustment: -49,
    total: 200,
    net: 167,
    tax: 33,
    taxBps: 2000,
  };
  const doc = {
    contentType: "application/pdf",
    filename: i.number + ".pdf",
    base64: Buffer.from("%PDF-1.7").toString("base64"),
  };
  let reply = link;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    return Response.json(reply);
  });
  const b = client.billing;
  await assert.rejects(() =>
    b.enroll({ ...input, customer: { ...input.customer, notify: true } }),
  );
  await assert.rejects(() => b.getInvoice("../refunds"));
  await assert.rejects(() => b.createPlan({ amount: 0 }));
  assert.equal(calls.length, 0);
  for (let n = 0; n < 2; n++) assert.deepEqual(await b.enroll(input), link);
  assert.equal(
    calls[0].init.headers["Idempotency-Key"],
    calls[1].init.headers["Idempotency-Key"],
  );
  assert.match(
    calls[0].init.headers["Idempotency-Key"],
    /^billing:[a-f0-9]{64}$/,
  );
  assert.equal(calls[0].url, baseUrl + "/v1/merchant/billing");
  assert.equal(calls[0].init.redirect, "error");
  reply = {
    ...link,
    url: "https://user@example.org/pay" + new URL(link.url).hash,
  };
  await assert.rejects(() => b.enroll(input));
  reply = { invoice: i, reminders: [] };
  assert.deepEqual(await b.getInvoice(i.id), reply);
  reply = { data: [i], nextCursor: null };
  assert.deepEqual(await b.listInvoices({ reference, status: "open" }), reply);
  assert.ok(
    calls.at(-1).url.endsWith("invoices?reference=studio-plan&status=open"),
  );
  reply = { data: [{ ...i, total: 201 }], nextCursor: null };
  await assert.rejects(() => b.listInvoices());
  reply = doc;
  assert.equal((await b.downloadInvoice(i.id)).bytes.toString(), "%PDF-1.7");
  reply = { ...doc, filename: "../private.pdf" };
  await assert.rejects(() => b.downloadInvoice(i.id));
  reply = { ...doc, base64: Buffer.from("<html>").toString("base64") };
  await assert.rejects(() => b.downloadInvoice(i.id));
});

test("fiscal: revision-bound rule, preview integrity and no write for malformed baskets", async (t) => {
  const b = client.billing,
    calls = [];
  const input = {
    country: "CI",
    version: 0,
    taxBps: 1800,
    category: "standard",
    treatment: "taxable",
    label: "TVA",
    enabled: true,
  };
  const rule = { ...input, id: randomUUID(), version: 1 };
  let reply = { action: "tax", rule };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    return Response.json(reply);
  });
  await assert.rejects(() =>
    b.publishTaxRule({ ...input, treatment: "exempt" }),
  );
  await assert.rejects(() => b.previewInvoice({ country: "CI", lines: [] }));
  assert.equal(calls.length, 0);
  assert.deepEqual(await b.publishTaxRule(input), rule);
  reply = { ...reply, rule: { ...rule, category: "other" } };
  await assert.rejects(() => b.publishTaxRule(input));
  const line = {
    planId: randomUUID(),
    quantity: 2,
    category: "standard",
    version: 1,
    pricing: "exclusive",
  };
  const basket = { country: "CI", lines: [line] };
  const totals = { net: 200, tax: 36, total: 236 };
  reply = {
    ...totals,
    country: "CI",
    currency: "XOF",
    lines: [
      { ...line, ...totals, line: 1, rule, unitAmount: 100, taxBps: 1800 },
    ],
  };
  assert.equal((await b.previewInvoice(basket)).tax, 36);
  assert.equal(calls.at(-1).url, baseUrl + "/v1/merchant/billing/preview");
  assert.equal(calls.at(-1).init.headers["Idempotency-Key"], undefined);
  reply.tax++;
  await assert.rejects(() => b.previewInvoice(basket));
});
test("fiscal: stable credit retries, response scope, detailed and safe PDF downloads", async (t) => {
  const b = client.billing,
    calls = [],
    invoiceId = randomUUID(),
    id = randomUUID();
  const input = {
    invoiceId,
    reason: "Return",
    expectedCredited: 0,
    kind: "after_payment",
    lines: [{ line: 1, amount: 120 }],
  };
  const amounts = { total: 120, tax: 20, net: 100 };
  const note = {
    ...amounts,
    id,
    invoiceId,
    number: "CN-2026-000001",
    invoiceNumber: "INV-2026-000001",
    currency: "USD",
    issuedAt: new Date().toISOString(),
    reason: "Return",
    kind: input.kind,
    lines: [{ line: 1, ...amounts }],
  };
  let reply = { action: "credit", creditNote: note };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) throw Error("lost response");
    return Response.json(reply);
  });
  await assert.rejects(() => b.getCreditNote(invoiceId, "../a"));
  await assert.rejects(() =>
    b.issueCreditNote({ ...input, lines: [...input.lines, ...input.lines] }),
  );
  assert.equal(calls.length, 0);
  await assert.rejects(() => b.issueCreditNote(input), /lost response/);
  assert.deepEqual(await b.issueCreditNote(input), note);
  assert.equal(
    calls[0].init.headers["Idempotency-Key"],
    calls[1].init.headers["Idempotency-Key"],
  );
  reply = note;
  assert.deepEqual(await b.getCreditNote(invoiceId, id), note);
  await assert.rejects(() => b.getCreditNote(randomUUID(), id));
  reply = {
    filename: note.number + ".pdf",
    contentType: "application/pdf",
    base64: Buffer.from("%PDF-1.4").toString("base64"),
  };
  assert.equal(
    (await b.downloadCreditNote(invoiceId, id)).filename,
    reply.filename,
  );
  await assert.rejects(() => b.downloadInvoice(invoiceId));
  reply.filename = "CN-2026-000001.pdf/../unsafe";
  await assert.rejects(() => b.downloadCreditNote(invoiceId, id));
});

const creditCase = () => {
  const id = randomUUID(),
    invoiceId = randomUUID(),
    amounts = { net: 84, tax: 17, total: 101 };
  const note = {
    ...amounts,
    id,
    invoiceId,
    number: "CN-2026-000008",
    invoiceNumber: "INV-2026-000017",
    currency: "EUR",
    issuedAt: refund.createdAt,
    reason: "Returned item",
    kind: "after_payment",
    lines: [{ line: 1, ...amounts }],
    refunds: [{ ...refund, creditNoteId: id }],
  };
  const credit = {
    invoiceId,
    kind: note.kind,
    reason: note.reason,
    expectedCredited: 0,
    refund: true,
    lines: [{ line: 1, amount: 101 }],
  };
  const settle = {
    invoiceId,
    noteId: id,
    expectedAmount: 101,
    currency: note.currency,
  };
  return { note, credit, settle };
};
test("billing: automatic refund requires a paid credit and a consistent attempt in the response", async (t) => {
  const { note, credit } = creditCase(),
    calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    return Response.json({ action: "credit", creditNote: note });
  });
  const b = client.billing;
  await assert.rejects(
    b.issueCreditNote({ ...credit, kind: "before_payment" }),
  );
  await assert.rejects(b.issueCreditNote({ ...credit, refund: "yes" }));
  assert.equal(calls.length, 0);
  assert.deepEqual(await b.issueCreditNote(credit), note);
  assert.equal(JSON.parse(calls[0].init.body).input.refund, true);
  note.refunds[0].creditNoteId = randomUUID();
  await assert.rejects(b.issueCreditNote(credit));
  delete note.refunds;
  await assert.rejects(b.issueCreditNote(credit));
});
test("billing: a fixed authorized retry, stable key across timeout, reject mismatched amounts and unsecured retries", async (t) => {
  const { note, settle } = creditCase(),
    calls = [];
  const b = client.billing;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) throw Error("lost response");
    return Response.json({ action: "refundCredit", creditNote: note });
  });
  for (const a of [0, -5, 5.5, undefined])
    await assert.rejects(b.refundCreditNote({ ...settle, expectedAmount: a }));
  await assert.rejects(b.refundCreditNote({ ...settle, retryOf: "bad" }));
  assert.equal(calls.length, 0);
  await assert.rejects(b.refundCreditNote(settle), /lost response/);
  assert.equal(calls.length, 1);
  assert.deepEqual(await b.refundCreditNote({ ...settle, amount: 999 }), note);
  assert.equal(
    calls[0].init.headers["Idempotency-Key"],
    calls[1].init.headers["Idempotency-Key"],
  );
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    action: "refundCredit",
    input: settle,
  });
  const retry = { ...settle, retryOf: refund.id };
  await assert.rejects(b.refundCreditNote(retry));
  note.refunds.push({ ...note.refunds[0], id: randomUUID() });
  await assert.rejects(b.refundCreditNote(retry));
  note.refunds[0].status = "failed";
  assert.deepEqual(await b.refundCreditNote(retry), note);
  assert.notEqual(
    calls[0].init.headers["Idempotency-Key"],
    calls.at(-1).init.headers["Idempotency-Key"],
  );
  note.refunds[1].amount = 99;
  await assert.rejects(b.refundCreditNote(retry));
});

const reconciled = {
  id: refund.id,
  createdAt: refund.createdAt,
  provider: refund.provider,
  currency: "EUR",
  amount: refund.amount,
  paymentId: refund.paymentId,
  orderId: "order-19",
  creditNote: {
    id: randomUUID(),
    invoiceId: randomUUID(),
    number: "CN-19",
    invoiceNumber: "INV-19",
    kind: "after_payment",
  },
  refund: { id: refund.id, status: refund.status, reference: refund.reference },
  status: "matched",
  issues: [],
  settlement: {
    payoutId: randomUUID(),
    payout: "po_1",
    line: "txn_1",
    date: "2026-08-15",
    currency: "EUR",
    fee: 0,
    net: 899,
    declared: 899,
    debit: 101,
    bank: { amount: 899, date: "2026-08-17", currency: "EUR", manual: false },
  },
};
test("read-only reconciliation filters, cursor, missing refund and documents without movements", async (t) => {
  const calls = [];
  let page = { data: [reconciled], nextCursor: null };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url: new URL(url), init });
    return Response.json(page);
  });
  assert.deepEqual(await client.reconciliation.get(refund.id), reconciled);
  const { creditNote: note } = reconciled;
  page.nextCursor = refund.id;
  const list = await client.reconciliation.list({
    paymentId: refund.paymentId,
    creditNoteId: note.id,
    invoiceId: note.invoiceId,
    limit: 1,
    extra: "skip",
  });
  assert.equal(list.nextCursor, refund.id);
  const { url, init } = calls[1];
  assert.equal(init.method, "GET");
  assert.equal(init.body, undefined);
  assert.equal(url.pathname, "/v1/merchant/refund-reconciliations");
  assert.equal(url.searchParams.get("creditNoteId"), note.id);
  assert.equal(url.searchParams.get("extra"), null);
  page = {
    data: [
      {
        ...reconciled,
        id: note.id,
        status: "document_only",
        refund: null,
        settlement: null,
        paymentId: null,
        orderId: null,
      },
    ],
    nextCursor: null,
  };
  assert.equal(
    (await client.reconciliation.list({ after: refund.id })).data[0].status,
    "document_only",
  );
  page.data = [];
  assert.equal(await client.reconciliation.get(refund.id), null);
  for (const query of [
    { invoiceId: "?" },
    { creditNoteId: "n" },
    { refundId: "" },
    { paymentId: "oops" },
    { limit: 21 },
    { limit: 0 },
    { limit: 1.5 },
  ]) {
    await assert.rejects(client.reconciliation.list(query), /Invalid/);
  }
  await assert.rejects(client.reconciliation.get(undefined), /Invalid/);
  assert.equal(calls.length, 4);
});
test("reconciliation refuses contradictions in matched evidence, exposes them for review", async (t) => {
  const s = reconciled.settlement;
  let row;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ data: [row], nextCursor: null }),
  );
  for (const patch of [
    { bank: null },
    { bank: { ...s.bank, amount: 901 } },
    { bank: { ...s.bank, entry: "internal" } },
    { net: 898 },
    { currency: "USD" },
    { debit: 99 },
  ]) {
    row = { ...reconciled, settlement: { ...s, ...patch } };
    await assert.rejects(client.reconciliation.get(refund.id), /Invalid/);
  }
  row = { ...row, status: "review", issues: ["refund_amount"] };
  assert.equal((await client.reconciliation.get(refund.id)).status, "review");
  await assert.rejects(client.reconciliation.get(randomUUID()), /Unexpected/);
  row = {
    ...reconciled,
    status: "awaiting_bank",
    issues: ["missing_credit"],
    settlement: { ...s, bank: null },
  };
  assert.equal(
    (await client.reconciliation.get(refund.id)).status,
    "awaiting_bank",
  );
});
