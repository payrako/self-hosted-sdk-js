import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { Payrako, verifyEvent } from "../dist/index.js";
test("entire payload and timestamp are authenticated", () => {
  const time = Date.now(),
    key = randomUUID(),
    body = '{"environment":"sandbox"}';
  const sig =
    time +
    "." +
    createHmac("sha256", key)
      .update(time + "." + body)
      .digest("hex");
  assert.equal(verifyEvent(body, sig, key).environment, "sandbox");
  assert.throws(() => verifyEvent(body + " ", sig, key));
  assert.throws(
    () => new Payrako({ apiKey: key, baseUrl: "http://remote.test" }),
  );
});
test("sends the key unchanged, including on explicit retry", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, ...init });
    return Response.json({ id: "demo" });
  });
  const sdk = new Payrako({ apiKey: "test" });
  for (let i = 0; i < 2; i++)
    await sdk.create(
      { kind: "payment", currency: "EUR", amount: 40 },
      "stable-id",
    );
  assert.equal(calls[0].headers["Idempotency-Key"], "stable-id");
  assert.equal(calls[1].headers["Idempotency-Key"], "stable-id");
});

test("optional connectors use the account, preview and payment contracts unchanged", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([
      init.method,
      new URL(url).pathname,
      init.body && JSON.parse(init.body),
    ]);
    return Response.json({});
  });
  const sdk = new Payrako({ apiKey: "test" });
  const policy = {
    schema: 1,
    strategy: "weighted",
    order: ["cobalt", "atlas"],
    fallback: true,
    weights: { cobalt: 30, atlas: 70 },
  };
  const payment = {
    kind: "payment",
    amount: 100,
    currency: "EUR",
    boundTo: "cobalt",
  };
  await sdk.capabilities();
  await sdk.accounts();
  await sdk.setProvider("cobalt", true);
  await sdk.rules();
  await sdk.simulate(policy, payment, "stable-id");
  await sdk.publish(policy, 1);
  await sdk.create(payment, "stable-id");
  assert.deepEqual(calls, [
    ["GET", "/v1/capabilities", undefined],
    ["GET", "/v1/accounts", undefined],
    ["POST", "/v1/accounts", { provider: "cobalt", enabled: true }],
    ["GET", "/v1/rules", undefined],
    ["POST", "/v1/simulate", { policy, request: payment, key: "stable-id" }],
    ["POST", "/v1/rules", { policy, expected: 1 }],
    ["POST", "/v1/operations", payment],
  ]);
});

test("direct payment input goes only to Payrako and the USSD action has no URL", async (t) => {
  const command = {
    kind: "payment",
    amount: 4900,
    currency: "XOF",
    boundTo: "jeko",
    direct: { paymentMethod: "mtn", payerPhone: "+2250500000000" },
  };
  const nextAction = { type: "ussd", paymentMethod: "mtn" };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new URL(url).origin, "http://127.0.0.1:4600");
    if (init.method === "POST") {
      assert.equal(new URL(url).pathname, "/v1/operations");
      assert.equal(init.headers["Idempotency-Key"], "direct-001");
      assert.deepEqual(JSON.parse(init.body), command);
      return Response.json({ id: "direct" });
    }
    assert.equal(new URL(url).pathname, "/v1/operations/direct");
    return Response.json({ state: "processing", nextAction });
  });
  const sdk = new Payrako({ apiKey: "test" });
  const { id } = await sdk.create(command, "direct-001");
  assert.deepEqual((await sdk.get(id)).nextAction, nextAction);
});
