import { Payrako, type Command, type Rule, type Provider } from "../src";
declare const standard: Payrako;
declare const extended: Payrako<"cobalt">;
const policy: Rule<"cobalt"> = {
  schema: 1,
  strategy: "weighted",
  fallback: true,
  order: ["atlas", "boreal", "cobalt"],
  overrides: [{ currency: "EUR", first: "cobalt" }],
  weights: { atlas: 40, boreal: 40, cobalt: 20 },
};
const payment: Command<"cobalt"> = {
  kind: "payment",
  currency: "EUR",
  amount: 100,
  boundTo: "cobalt",
};
extended.publish(policy, 1);
extended.simulate(policy, payment, "order-001");
extended.create(payment, "order-001").then((op) => {
  const first: Provider<"cobalt"> = op.routing.order[0];
  return first;
});
extended.setProvider("cobalt", true);
// @ts-expect-error Standard clients retain the shipped registry.
standard.setProvider("cobalt", true);
// @ts-expect-error Each client opts into its own extension names.
extended.setProvider("unregistered", true);
// @ts-expect-error Extra names do not widen operation kinds.
extended.create({ ...payment, kind: "cobalt" }, "order-001");
// @ts-expect-error Extra names do not widen currency codes.
extended.create({ ...payment, currency: "cobalt" }, "order-001");

declare const directClient: Payrako<"cobalt" | "jeko">;
const direct = {
  kind: "payment",
  currency: "XOF",
  amount: 4900,
  boundTo: "jeko",
  direct: { paymentMethod: "wave", payerPhone: "+2250700000000" },
} as const;
directClient.create(payment, "ordinary-001");
directClient.create(direct, "direct-001").then(async ({ id }) => {
  const { nextAction } = await directClient.get(id);
  if (nextAction?.type === "redirect") return nextAction.url;
  if (nextAction?.type === "ussd") {
    // @ts-expect-error USSD never supplies a checkout link.
    return nextAction.url;
  }
});
directClient.accounts().then((a) => a.direct?.jeko?.methods);
directClient.simulate({ ...policy, order: ["jeko"] }, direct, "direct-001");
// @ts-expect-error The standard catalog does not advertise Jèko.
standard.create(direct, "direct-001");
// @ts-expect-error A Jèko payment requires an operator and a phone number.
directClient.create({ ...direct, direct: undefined }, "direct-001");
// @ts-expect-error Jèko direct is XOF only.
directClient.create({ ...direct, currency: "EUR" }, "direct-001");
// @ts-expect-error No manual capture on this rail.
directClient.create({ ...direct, capture: "manual" }, "direct-001");
directClient.create(
  // @ts-expect-error Jèko checkout is not a direct operator.
  { ...direct, direct: { ...direct.direct, paymentMethod: "jeko" } },
  "direct-001",
);
// @ts-expect-error Do not forward phone numbers to other providers.
directClient.create({ ...direct, boundTo: "atlas" }, "direct-001");

const live = new Payrako({ apiKey: "example", baseUrl: "https://example.org" });
live.payments.create({
  amount: 100,
  currency: "XOF",
  paymentMethod: "mtn",
  reference: "order-1",
  customer: { phone: "+2250700000000" },
});
live.payments.create({
  amount: 100,
  currency: "EUR",
  paymentMethod: "hosted",
  reference: "order-2",
});
// @ts-expect-error A direct operator needs a customer telephone number.
live.payments.create({
  amount: 100,
  currency: "XOF",
  paymentMethod: "mtn",
  reference: "order-1",
});
// @ts-expect-error No card payments through a direct operator.
live.payments.create({
  amount: 100,
  currency: "USD",
  paymentMethod: "mtn",
  reference: "order-1",
  customer: { phone: "+2250700000000" },
});
