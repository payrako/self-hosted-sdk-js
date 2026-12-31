import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Payrako, MerchantEnvironments } from "../dist/index.js";

const sandbox = {
  apiKey: "prk_test_" + randomUUID(),
  baseUrl: "https://test.example.org",
};
const production = {
  apiKey: "prk_live_" + randomUUID(),
  baseUrl: "https://pay.example.org",
};

test("environment selection is explicit and never falls back", async (t) => {
  const calls = t.mock.method(globalThis, "fetch", () => {
    throw Error("unexpected network");
  });
  const client = new MerchantEnvironments({ sandbox });
  assert.throws(() => client.select("production"));
  assert.throws(() => client.select("live"));
  assert.throws(
    () =>
      new MerchantEnvironments({ sandbox: production, production: sandbox }),
  );
  assert.throws(() => new Payrako({ ...sandbox, environment: "production" }));
  assert.throws(() => new Payrako({ ...production, environment: "sandbox" }));
  assert.throws(() => new Payrako({ ...sandbox, environment: "staging" }));
  assert.throws(
    () =>
      new MerchantEnvironments({
        sandbox,
        production: { ...production, baseUrl: "http://localhost" },
      }),
  );
  assert.equal(new Payrako({ apiKey: "legacy-demo" }).environment, "sandbox");
  await assert.rejects(client.select("sandbox").payments.list());
  assert.equal(calls.mock.callCount(), 0);
});
test("concurrent calls retain their origin, key, and environment", async (t) => {
  const client = new MerchantEnvironments({ sandbox, production });
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    await new Promise((resolve) => setImmediate(resolve));
    const mode = options.headers["Payrako-Environment"];
    const config = mode === "production" ? production : sandbox;
    assert.equal(options.headers.Authorization, "Bearer " + config.apiKey);
    assert.equal(new URL(url).origin, config.baseUrl);
    seen.push(mode);
    return Response.json(
      mode === "production"
        ? { data: [], nextCursor: null }
        : { items: [], next: null },
    );
  });
  const first = client.select("sandbox");
  const second = client.select("production");
  assert.equal(client.select("sandbox"), first);
  assert.equal(first.environment, "sandbox");
  assert.equal(second.environment, "production");
  assert.throws(() => {
    first.environment = "production";
  });
  assert(!JSON.stringify(client).includes("prk_"));
  await Promise.all([
    first.list(),
    second.payments.list(),
    client.select("sandbox").list(),
  ]);
  assert.deepEqual(seen.sort(), ["production", "sandbox", "sandbox"]);
});
