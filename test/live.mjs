import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  verifyLiveEvent,
  verifyMerchantEvent,
  isReconciliation,
} from "../dist/index.js";

const key = randomBytes(32),
  secret = "whsec_" + key.toString("base64"),
  id = randomUUID();
const event = {
  id,
  tenant: randomUUID(),
  environment: "live",
  timestamp: new Date().toISOString(),
  type: "webhook.test",
  data: null,
};
function signed(body, offset = 0) {
  const time = Math.floor(Date.now() / 1000) + offset;
  const signature = createHmac("sha256", key)
    .update(id + "." + time + ".")
    .update(body)
    .digest("base64");
  return {
    "webhook-id": id,
    "webhook-timestamp": String(time),
    "webhook-signature": "v1," + signature,
  };
}
test("live signature covers raw bytes, id and fresh timestamp", () => {
  const body = Buffer.from(JSON.stringify(event, null, 2));
  const headers = signed(body);
  assert.deepEqual(verifyLiveEvent(body, headers, secret), event);
  assert.deepEqual(
    verifyLiveEvent(body.toString(), new Headers(headers), secret),
    event,
  );
  for (const changed of [
    signed(body, 301),
    signed(body, -301),
    { ...headers, "webhook-id": randomUUID() },
    { ...headers, "webhook-signature": "v1,broken" },
    {},
  ])
    assert.throws(() => verifyLiveEvent(body, changed, secret), /signature/);
  assert.throws(
    () => verifyLiveEvent(JSON.stringify(event), headers, secret),
    /signature/,
  );
  assert.throws(
    () =>
      verifyLiveEvent(
        body,
        headers,
        "whsec_" + randomBytes(32).toString("base64"),
      ),
    /signature/,
  );
});
test("live event revision and status agree with the signed message", () => {
  const payment = {
    ...event,
    type: "payment.confirmed",
    data: {
      id: randomUUID(),
      orderId: "abc",
      amount: 200,
      currency: "USD",
      status: "confirmed",
      provider: "stripe",
      method: "hosted",
      revision: 2,
    },
  };
  const body = JSON.stringify(payment);
  assert.deepEqual(verifyLiveEvent(body, signed(body), secret), payment);
  for (const patch of [
    { id: randomUUID() },
    { environment: "sandbox" },
    { type: "payment.declined" },
    { data: { ...payment.data, revision: 0 } },
  ]) {
    const invalid = JSON.stringify({ ...payment, ...patch });
    assert.throws(
      () => verifyLiveEvent(invalid, signed(invalid), secret),
      /Invalid live event/,
    );
  }
});

test("combined event verification preserves strict payment consumers and validates case revisions", () => {
  const alert = {
    ...event,
    type: "reconciliation.opened",
    data: {
      id: randomUUID(),
      version: 1,
      state: "open",
      kind: "payout",
      severity: "critical",
      issues: ["bank_amount"],
    },
  };
  const raw = JSON.stringify(alert);
  const result = verifyMerchantEvent(raw, signed(raw), secret);
  assert.deepEqual(result, alert);
  assert.equal(isReconciliation(result), true);
  const missing = JSON.stringify({
    ...alert,
    data: { ...alert.data, kind: "refund", issues: ["refund_missing"] },
  });
  assert.equal(
    verifyMerchantEvent(missing, signed(missing), secret).data.kind,
    "refund",
  );
  assert.throws(
    () => verifyLiveEvent(raw, signed(raw), secret),
    /Invalid live event/,
  );
  const ping = JSON.stringify(event);
  assert.equal(
    isReconciliation(verifyMerchantEvent(ping, signed(ping), secret)),
    false,
  );
  assert.throws(
    () => verifyMerchantEvent(raw + " ", signed(raw), secret),
    /signature/,
  );
  for (const patch of [
    { type: "reconciliation.invalid" },
    { data: { ...alert.data, version: 0 } },
    { data: { ...alert.data, issues: [] } },
    { type: "reconciliation.resolved" },
    { data: null },
  ]) {
    const wrong = JSON.stringify({ ...alert, ...patch });
    assert.throws(
      () => verifyMerchantEvent(wrong, signed(wrong), secret),
      /Invalid live event/,
    );
  }
});

test("refund.updated requires the opt-in verifier and validates the signed revision", async () => {
  const { verifyAllMerchantEvents } = await import("../dist/index.js");
  const data = {
    id: randomUUID(),
    paymentId: randomUUID(),
    reference: "return-02",
    currency: "EUR",
    amount: 34,
    provider: "stripe",
    revision: 2,
    status: "succeeded",
  };
  const payload = { ...event, type: "refund.updated", data };
  const withNote = { ...payload, data: { ...data, creditNoteId: data.id } };
  const linked = JSON.stringify(withNote);
  assert.deepEqual(
    verifyAllMerchantEvents(linked, signed(linked), secret),
    withNote,
  );
  const invalid = JSON.stringify({
    ...payload,
    data: { ...data, creditNoteId: "bad" },
  });
  assert.throws(() =>
    verifyAllMerchantEvents(invalid, signed(invalid), secret),
  );
  const raw = JSON.stringify(payload);
  assert.deepEqual(verifyAllMerchantEvents(raw, signed(raw), secret), payload);
  assert.throws(() => verifyMerchantEvent(raw, signed(raw), secret));
  assert.throws(() => verifyLiveEvent(raw, signed(raw), secret));
  const altered = JSON.stringify({ ...payload, data: { ...data, amount: 0 } });
  assert.throws(() => verifyAllMerchantEvents(altered, signed(raw), secret));
  assert.throws(() =>
    verifyAllMerchantEvents(altered, signed(altered), secret),
  );
});

test("dispute.updated validates a signed, minimal dispute with a separate verifier", async () => {
  const { verifyMerchantWebhook, verifyAllMerchantEvents } =
    await import("../dist/index.js");
  const data = {
    id: randomUUID(),
    paymentId: randomUUID(),
    amount: 100,
    currency: "EUR",
    provider: "adyen",
    revision: 3,
    status: "reversed",
    response: "sent",
    funds: "reinstated",
    dueAt: null,
  };
  const payload = { ...event, type: "dispute.updated", data };
  const raw = JSON.stringify(payload);
  assert.deepEqual(verifyMerchantWebhook(raw, signed(raw), secret), payload);
  assert.throws(() => verifyAllMerchantEvents(raw, signed(raw), secret));
  assert.throws(() => verifyMerchantWebhook(raw + " ", signed(raw), secret));
  for (const patch of [
    { revision: 0 },
    { amount: -1 },
    { status: "new" },
    { funds: "debited" },
    { response: "other" },
    { dueAt: "unknown" },
  ]) {
    const wrong = JSON.stringify({ ...payload, data: { ...data, ...patch } });
    assert.throws(() => verifyMerchantWebhook(wrong, signed(wrong), secret));
  }
});

test("subscription updates require a valid signed revision and an opted-in verifier", async () => {
  const { verifySubscriptionWebhook, verifyMerchantWebhook } =
    await import("../dist/index.js");
  const data = {
    id: randomUUID(),
    provider: "jeko",
    amount: 500,
    currency: "XOF",
    cadence: "week",
    status: "due",
    paid: 1,
    revision: 3,
    paymentId: randomUUID(),
    nextDue: event.timestamp,
  };
  const payload = { ...event, type: "subscription.updated", data };
  const raw = JSON.stringify(payload);
  assert.deepEqual(
    verifySubscriptionWebhook(raw, signed(raw), secret),
    payload,
  );
  assert.throws(() => verifyMerchantWebhook(raw, signed(raw), secret));
  assert.throws(() =>
    verifySubscriptionWebhook(raw + " ", signed(raw), secret),
  );
  for (const bad of [
    { paid: -1 },
    { revision: 0 },
    { amount: 0 },
    { currency: "EUR" },
    { cadence: "hour" },
  ]) {
    const invalid = JSON.stringify({ ...payload, data: { ...data, ...bad } });
    assert.throws(() =>
      verifySubscriptionWebhook(invalid, signed(invalid), secret),
    );
  }
});
