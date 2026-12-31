# @payrako/node

[Install Payrako on a VPS](https://github.com/payrako/self-hosted#quick-start) · [Guide en français](https://github.com/payrako/self-hosted/blob/main/docs/fr.md) · [Apache-2.0](LICENSE)

Server-side Node 24 TypeScript client. Local package only. Do not install an unverified registry package. Node 24, pnpm 11.20.0. Run `pnpm install --frozen-lockfile --ignore-scripts && pnpm lint && pnpm test`. Import from the built package. See payrako/self-hosted-core docs/architecture and docs/API.md for examples.

## Select an environment for one merchant · 0.11.0

Create clients once per merchant on your server. Resolve both credentials from that merchant’s secret store. Derive the selection from trusted server configuration. Keep it out of public request parameters.

```ts
import { MerchantEnvironments, Payrako } from "@payrako/node"

const clients = new MerchantEnvironments({
  sandbox: { apiKey: process.env.PAYRAKO_TEST_KEY! },
  production: {
    apiKey: process.env.PAYRAKO_LIVE_KEY!,
    baseUrl: process.env.PAYRAKO_LIVE_ORIGIN!,
  },
})

const testClient = clients.select("sandbox")
const productionClient = clients.select("production")

// Read queries use the endpoint family for the selected key.
const simulated = await testClient.list()
const collected = await productionClient.payments.list()

// A single-environment service can assert its environment at startup.
const sandbox = new Payrako({
  environment: "sandbox",
  apiKey: process.env.PAYRAKO_TEST_KEY!,
})
```

Omit the production entry and the production calls for a test-only integration. An unavailable selection throws. Explicit selection requires a `prk_test_` or `prk_live_` key for its matching environment. A production key always requires an explicit HTTPS origin. Each client holds its own credentials for concurrent requests. Switching the dashboard never retargets SDK calls, retries, events or checkout links. Keep event secrets and idempotency records separate per merchant and environment. The server checks the key and its permissions on every request.

## Existing Sandbox client

```js
import { Payrako } from './dist/index.js'
const client = new Payrako({ apiKey: process.env.API_KEY })
const operation = await client.create({
  kind: 'payment', currency: 'EUR', amount: 4900
}, 'demo-order-1001')
console.log((await client.get(operation.id)).state)
```

Persist the idempotency key with the order. Supply the same key on communication failure. Never treat the first response as proof of settlement. Verify webhook signatures with verifyEvent(rawBody, signature, tenantSigningKey) before processing. Deduplicate the returned event ID. Generate types with `pnpm exec openapi-typescript openapi.json --default-non-nullable false -o src/api.ts`.

## Optional sandbox processors

The SDK keeps the default v1 processor names. A deployment with reviewed extensions can declare extra names explicitly. JavaScript callers use the same methods without type arguments.

```ts
const sandbox = new Payrako<"cobalt">({ apiKey: process.env.API_KEY! })
const caps = await sandbox.capabilities()
const { enabled } = await sandbox.accounts()
const { policy } = await sandbox.rules()
if (caps.cobalt?.payment === "simulated" && enabled.includes("cobalt")) {
  const preview = await sandbox.simulate(
    { ...policy, strategy: "priority", order: ["cobalt", "atlas"], overrides: [], weights: undefined },
    { kind: "payment", amount: 4900, currency: "EUR" },
    "demo-order-1001"
  )
  console.log(preview.order)
}
```

The type parameter has no runtime effect. After operator installation, use `setProvider("cobalt", true)` to connect the merchant and `publish(policy, expectedVersion)` to change its rule. Preview first. See the [connector guide](https://github.com/payrako/self-hosted-core/blob/main/docs/CONNECTORS.md). Run `pnpm typecheck` for both default and extended consumer types.

## Direct Jèko payments

Use a client with the `"jeko"` extension only on a [configured Payrako sandbox](https://github.com/payrako/self-hosted-core/blob/main/docs/JEKO.md). Connect the merchant and publish a rule that includes the processor before creating a payment.

```ts
import { Payrako } from "./dist/index.js"

const client = new Payrako<"jeko">({ apiKey: process.env.API_KEY! })
const payment = await client.create({
  kind: "payment",
  amount: 4900,
  currency: "XOF",
  boundTo: "jeko",
  direct: { paymentMethod: "wave", payerPhone: "+2250700000000" }
}, "example-order-1002")

// Read again when the asynchronous worker updates the operation.
const { state, nextAction } = await client.get(payment.id)
if (nextAction?.type === "redirect") {
  // Offer nextAction.url only to the payer.
} else if (nextAction?.type === "ussd") {
  // Keep the current screen open. No link or PIN is needed here.
}
```

Use fictional numbers only. Payrako sets `forceProviderDirect` in the provider request and never accepts it from a client. Wait for `state === "succeeded"` before fulfilling an order. Reuse the order key across network retries and never resubmit an uncertain collection under a new key.

## Live notifications

Use `verifyLiveEvent` on the receiving server with the exact raw bytes, the incoming Node headers or a Fetch Headers object, and the signing key from **Reconciliation → Live reconciliation**. Each key belongs to one destination and merchant. Keep the expected merchant ID in server configuration. Continue to use `verifyEvent` for sandbox events.

```ts
import { verifyLiveEvent } from "@payrako/node"

async function receive(request: Request) {
  const body = Buffer.from(await request.arrayBuffer())
  let event
  try {
    event = verifyLiveEvent(body, request.headers, signingKey)
  } catch {
    return new Response(null, { status: 401 })
  }
  if (event.tenant !== expectedMerchant) return new Response(null, { status: 403 })
  if (event.type === "webhook.test") {
    return new Response(null, { status: 204, headers: { "Payrako-Ack": event.id } })
  }
  await inbox.recordOnce(event.tenant, event.id, event)
  return new Response(null, { status: 204 })
}
```

Provide `signingKey`, `expectedMerchant` and a durable `inbox` in your application. Limit request size before buffering. The verifier accepts timestamps within five minutes. Process the inbox transactionally using increasing `data.revision` per collection `data.id`. A delayed notification may describe an earlier payment state. The same event ID can arrive more than once. Amounts use XOF units or EUR and USD cents. See the [delivery contract](https://github.com/payrako/self-hosted-core/blob/main/docs/LIVE-WEBHOOKS.md).

## Reconciliation alerts

Before enabling [signed case alerts](https://github.com/payrako/self-hosted-core/blob/main/docs/DISCREPANCIES.md#signed-alerts), use `verifyMerchantEvent` in the handler above in place of `verifyLiveEvent`. Keep the tenant check, test acknowledgement and durable inbox. The original verifier still accepts only payment and test notifications.

```ts
import { isReconciliation, verifyMerchantEvent } from "@payrako/node"

const event = verifyMerchantEvent(body, request.headers, signingKey)
if (event.tenant !== expectedMerchant) throw Error("Unexpected merchant")
if (isReconciliation(event)) {
  await caseInbox.recordOnce(event.tenant, event.id, event)
}
```

This branch supplements the existing payment and test handlers. Return a 2xx response only after a durable write. In your consumer, apply increasing `data.version` per merchant and case ID. Payment events use their own `data.revision` per collection. Retries reuse the same event ID. Notes and financial details stay in the console. A version can skip over journal entries excluded by the alert rules.

## Merchant payment API · 0.2.0

Use this server-only interface with an approved merchant and a live key. The operator supplies the HTTPS origin. Pass only the origin, without a path. No Payrako cloud URL is assumed. Never expose a key, payer phone or temporary link in logs or client code.

```js
import { Payrako } from "@payrako/node";
const payrako = new Payrako({
  apiKey: process.env.PAYRAKO_SECRET_KEY,
  baseUrl: process.env.PAYRAKO_API_URL
});
const page = await payrako.payments.list({ limit: 20 });
if (page.nextCursor) {
  const next = await payrako.payments.list({ after: page.nextCursor });
}
```

The following calls can initiate a **real collection**. Use a fresh order reference for each purchase. Persist the exact intent before sending.

```js
const payment = await payrako.payments.create({
  reference: order.reference,
  currency: "XOF",
  amount: 100,
  paymentMethod: "wave",
  customer: { phone: order.phone }
}, { idempotencyKey: order.paymentKey });

const current = await payrako.payments.get(payment.id);
const matching = await payrako.payments.list({ reference: order.reference });
```

For a hosted link use `{ reference: order.reference, currency: "EUR", amount: 500, paymentMethod: "hosted" }`. Amounts use XOF units or EUR/USD cents. A hosted link uses the merchant's published Stripe/Adyen policy. Ensure customer consent.

The SDK derives a stable idempotency key from the reference when one is omitted. If supplying your own, reuse the exact key across all retries and application key rotations. The SDK never automatically resends a payment. After transport failure retry create with identical parameters. Do not create another order after an uncertain response. A matching replay returns current status and may recover a pending payer action. Read endpoints exclude those actions.

Check the [API guide](https://github.com/payrako/self-hosted-core/blob/main/docs/MERCHANT-API.md) for all states and recovery. The v1 webhook envelope retains the original payment.confirmed event for Adyen authorization. The new REST projection returns authorized for that case. Verify capture separately. A successful HTTP response is not settlement evidence.

The existing client methods remain sandbox-only. Signature verification exports remain compatible. Regenerate payment types with `pnpm exec openapi-typescript merchant.json -o src/merchant-api.ts` and format with Prettier. The package remains private and can be installed from a locally built tarball.

## Hosted merchant checkout · 0.3.0

Use the live server client configured above. The Checkout tab must be enabled with a published profile. The server owns the order. Keep the complete payment link private and give it only to the intended payer.

```js
const session = await payrako.checkout.create({
  reference: order.reference,
  amount: 100,
  currency: "XOF"
}, { idempotencyKey: order.checkoutKey })

if (session.status === "open" && session.url) {
  // Deliver this exact URL to the payer, including the fragment.
  await presentToPayer(session.url)
}
const current = await payrako.checkout.get(session.id)
if (current.paymentId) {
  const payment = await payrako.payments.get(current.paymentId)
  // Match the reference, amount, currency and payment state to your order.
}
const page = await payrako.checkout.list({ reference: order.reference, limit: 10 })
```

If no explicit idempotency key is supplied, the SDK derives a stable checkout key from the reference. The issuing key can replay the same request to recover an open link. Reads and lists never return a URL. An expired or cancelled link requires a new idempotency key, after verifying there was no payment. `await payrako.checkout.cancel(session.id)` closes an open session and rejects a submitted session. It never cancels a payment or refunds a charge. Treat submitted as a hand-off. Check paymentStatus and the [payment and checkout guide](https://github.com/payrako/self-hosted-core/blob/main/docs/CHECKOUT.md).

## Full and partial live refunds · 0.4.0

Use the server-side client with an approved merchant, enabled refunds and a key with `read` and `refunds`. Never accept an amount or payment identifier directly from an unauthenticated client. Resolve the original payment and return reference from your own order records.

```ts
const before = await payrako.refunds.balance(order.paymentId)
if (before.blocked || before.currency !== 'EUR' || before.remaining < 40)
  throw Error('Review payment before issuing this return')

const refund = await payrako.refunds.create({
  paymentId: order.paymentId,
  reference: order.returnReference,
  amount: 40,
  currency: 'EUR',
  reason: 'requested_by_customer',
}, { idempotencyKey: order.returnKey })

const current = await payrako.refunds.get(refund.id)
const page = await payrako.refunds.list({ paymentId: order.paymentId, limit: 20 })
```

This example requests €0.40. Omit `amount` to return the available balance at submission. Use a distinct reference for each partial return. The optional explicit key must be stable. Otherwise the SDK derives a stable key from the reference. Retry the same input and key after a timeout, or query `list({ reference })`. A recorded response can be `unknown`, `pending`, `accepted`, `succeeded`, `failed` or `reversed`. Adyen acceptance can be followed by a failure or reversal.

Before subscribing to `refund.updated` in the dashboard, use `verifyAllMerchantEvents(raw, headers, secret)` on exact request bytes. This also accepts previous payment and reconciliation events. Deduplicate by event ID, store increasing revisions per refund ID and resolve gaps with `refunds.get`. Existing verifiers retain their event types. Review [operator prerequisites and recovery](https://github.com/payrako/self-hosted-core/blob/main/docs/REFUNDS.md).

## Live disputes · 0.5.0

Use a live merchant key with the separate `disputes` scope. Enable the merchant in the [operator runbook](https://github.com/payrako/self-hosted-core/blob/main/docs/DISPUTES.md). All amounts use minor units. Keep evidence and secrets off the browser and logs.

```ts
import { Payrako, type DisputeResponse } from '@payrako/node'

export async function inspect(client: Payrako, paymentId: string) {
  const page = await client.disputes.list({ paymentId, limit: 20 })
  return page.data
}

export async function submitApproved(
  client: Payrako, id: string, approved: DisputeResponse, key: string
) {
  const current = await client.disputes.get(id)
  const rules = await client.disputes.requirements(id)
  if (current.revision !== approved.revision || rules.revision !== approved.revision)
    throw new Error('Review the changed case before submitting')
  return client.disputes.respond(id, approved, { idempotencyKey: key })
}
```

Prepare the response from `requirements`. For Stripe send `{ action: 'defend', reasonCode: 'evidence', message, revision, consent: true }` and optionally one `uncategorized_file`. Adyen expects an applicable reason code and documents of the requested types. Files use `{ type, content }` with canonical Base64. Up to six PDF or JPEG documents, 3 MiB total, subject to `maxPdfBytes` and scheme limits. Acceptance is irreversible and uses `{ action: 'accept', revision, consent: true }` without evidence.

A response can be `unknown` even after an HTTP success. Read the case and check with the processor. Use the original key and exact payload to recover the current state after a transport error. The default key is deterministic per case and revision. A provisional reversal does not settle the case. Use `verifyMerchantWebhook(raw, headers, secret)` for signed `dispute.updated` events and all previous merchant events. The older narrower verifiers continue to reject dispute events. Persist the highest revision and deduplicate event IDs.

## Live subscriptions · 0.6.0

Use an authenticated server with a live key scoped to `subscriptions` and the merchant's explicit opt-in. Read the [operator guide](https://github.com/payrako/self-hosted-core/blob/main/docs/SUBSCRIPTIONS.md). Create an immutable fixed amount in minor units. Share the returned private URL only with the intended payer. Never log it. The URL can also stop renewals. The first approval window lasts 24 hours.

```ts
import { Payrako, type SubscriptionInput, verifySubscriptionWebhook } from "@payrako/node"

export async function createMembership(client: Payrako, reference: string) {
  const terms: SubscriptionInput = {
    provider: "stripe", method: "hosted", reference,
    amount: 1990, currency: "EUR", cadence: "month", cycles: 12
  }
  const { id, url } = await client.subscriptions.create(terms)
  return { id, url }
}

export async function pauseAfterApproval(client: Payrako, id: string, approvedRevision: number) {
  return client.subscriptions.pause(id, { revision: approvedRevision, consent: true })
}

export function readUpdate(raw: Buffer, headers: Headers, secret: string) {
  const event = verifySubscriptionWebhook(raw, headers, secret)
  if (event.type === "subscription.updated") {
    return { eventId: event.id, tenant: event.tenant, ...event.data }
  }
}
```

`subscriptions.list({reference, status, limit, after})` supports exact matching and cursor pagination. Use `subscriptions.get(id)` for the 100 most recent payments and revisions. Show the returned amount, status and revision before requesting an action. Methods `pause`, `resume` and `cancel` all require explicit consent with that revision. The general method is `change(id, {action, revision, consent: true})`. Repeat an identical write with its original key after a lost response. Defaults derive from the merchant reference or the ID and revision. A replay returns the latest state. The URL is only returned while pending. A new purchase needs a new reference.

Stripe and Adyen card mandates support automatic renewals in EUR and USD. Jèko XOF requires payer approval each time. A queued or ambiguous payment may still complete after cancellation. Check the associated payment before acting. The merchant receives signed revision snapshots only when subscribed to them. Switch to `verifySubscriptionWebhook` before enabling these events. It accepts the earlier merchant event families. Persist the event ID once, scope processing to the tenant and ignore older revisions.

## Billing · 0.7.0

The [billing API](https://github.com/payrako/self-hosted-core/blob/main/docs/BILLING.md) requires an explicitly approved merchant, MFA-enabled billing profile and a dedicated server-side live key with `read` and `billing`. Add `subscriptions` for agreement creation and repricing. Configure the original processor and checkout before enrollment. This example uses fictional data. Use a stable unique reference per sale and deliver a returned URL privately. A replay after acceptance can return a null URL.

```ts
import { Payrako, type PlanInput } from "@payrako/node"

export async function start(apiKey: string, baseUrl: string) {
  const client = new Payrako({ apiKey, baseUrl })
  const billing = client.billing
  const product = await billing.createProduct({ code: "studio", name: "Studio" })
  const input: PlanInput = {
    productId: product.id,
    code: "team-month",
    name: "Équipe",
    cadence: "month",
    amount: 2400,
    currency: "EUR",
    taxBps: 2000,
    trialDays: 14,
  }
  const plan = await billing.createPlan(input)
  const agreement = await billing.enroll({
    reference: "demo-001",
    planId: plan.id,
    provider: "stripe",
    method: "hosted",
    customer: { name: "Studio Démo", address: "Adresse fictive" },
  })
  return agreement.url
}

export async function recent(client: Payrako, reference: string) {
  const { data } = await client.billing.listInvoices({ reference, limit: 1 })
  if (!data.length) return null
  const { invoice, reminders } = await client.billing.getInvoice(data[0].id)
  const { filename, bytes } = await client.billing.downloadInvoice(invoice.id)
  return { invoice, reminders, filename, bytes }
}
```

Use `client.billing.catalog({ reference })` to retrieve agreements. Call `quote({ subscriptionId, revision, planId, mode: "prorate" })` to propose an adjustment on the next invoice. Use `"next_cycle"` to omit the adjustment. The payer must accept the proposal using the private link before expiry. The default retry key is stable per action and reference or price decision. Pass `{ idempotencyKey }` as the second argument for a new proposal at the same revision. `archive({ kind: "plan", id })` stops new sales. Existing agreements continue. Use `client.subscriptions` for pause, resume and cancellation. Store documents with private access controls and never log the customer, private link, PDF or credentials.

## Itemized billing and credit notes · 0.8.0

See [fiscal documents](https://github.com/payrako/self-hosted-core/blob/main/docs/FISCAL.md) for controls, rounding, limitations and recovery. Existing `billing` keys can preview and read documents. Grant `fiscal` explicitly to trusted services publishing merchant-approved rates or issuing credit notes. Also grant `subscriptions` to enroll or reduce an unpaid invoice. The sample rate is illustrative. Use current rule versions, compatible plan IDs and verified customer information. Keep the exact reviewed basket and reference for enrollment.

```ts
import type { Payrako, Basket, CreditNoteInput, Enrollment } from "@payrako/node"

export function publishExample(client: Payrako) {
  return client.billing.publishTaxRule({
    country: "FR", category: "standard", version: 0,
    label: "TVA", taxBps: 2000, treatment: "taxable", enabled: true,
  })
}

export async function prepare(client: Payrako, service: string, addOn: string) {
  const { taxRules } = await client.billing.catalog()
  const rule = taxRules?.find(r =>
    r.enabled && r.country === "FR" && r.category === "standard")
  if (!rule) throw new Error("Missing approved rate")
  const { country, category, version } = rule
  const basket: Basket = {
    country,
    lines: [
      { planId: service, category, version, quantity: 1, pricing: "exclusive" },
      { planId: addOn, category, version, quantity: 2, pricing: "inclusive" },
    ],
  }
  const preview = await client.billing.previewInvoice(basket)
  return { basket, preview }
}

export function enrollApproved(client: Payrako, basket: Basket,
  reference: string, customer: Enrollment["customer"]) {
  return client.billing.enroll({
    planId: basket.lines[0].planId, basket, reference, customer,
    provider: "stripe", method: "hosted",
  })
}

export async function issueApproved(client: Payrako, request: CreditNoteInput,
  idempotencyKey: string) {
  const note = await client.billing.issueCreditNote(request, { idempotencyKey })
  return client.billing.downloadCreditNote(request.invoiceId, note.id)
}
```

Read `client.billing.getInvoice(invoiceId)` before issuing a correction. Display the original total, amount due, credit history, and each line's remaining gross. Bind operator approval to the exact request and persist the idempotency key with it. An example for an eligible paid invoice with no prior credits is `{ invoiceId, expectedCredited: 0, kind: "after_payment", reason: "Item returned", lines: [{ line: 1, amount: 300 }] }`. This issues an accounting document. Use the explicit settlement options below to request a refund. For an eligible open invoice use `before_payment`. Fully crediting it requires explicit `closeAgreement: true` and cancels the agreement. Never infer closure from a button default. Use `getCreditNote(invoiceId, noteId)` for details. Do not log the private result.

## Credit note refunds · 0.9.0

Requires [core 023](https://github.com/payrako/self-hosted-core/blob/main/docs/CREDIT-REFUNDS.md) and an enabled merchant with `read`, `billing`, `fiscal` and `refunds` on the server key. Enrollment separately requires `subscriptions`. Only original Stripe or Adyen payments with verified capture are eligible. Use `billing.getInvoice` to review the line balances, prior credits, `refundEligibility` and the merchant's PSP history.

```ts
import type { Payrako, CreditNoteInput, RefundCreditInput } from "@payrako/node"

type ApprovedCredit = Pick<CreditNoteInput, "invoiceId" | "expectedCredited" | "reason" | "lines">

export function issueAndRefund(client: Payrako, approved: ApprovedCredit, idempotencyKey: string) {
  return client.billing.issueCreditNote(
    { ...approved, kind: "after_payment", refund: true },
    { idempotencyKey },
  )
}

export function refundExisting(client: Payrako, approved: RefundCreditInput, idempotencyKey: string) {
  return client.billing.refundCreditNote(approved, { idempotencyKey })
}

export async function latestAttempt(client: Payrako, invoiceId: string, noteId: string) {
  const note = await client.billing.getCreditNote(invoiceId, noteId)
  return note.refunds?.at(-1)
}
```

Choose one workflow per note. Use `issueAndRefund` to settle a new credit, e.g. `{ invoiceId, expectedCredited: 0, lines: [{ line: 1, amount: 300 }], reason: "Item returned" }` on a paid invoice with at least 300 minor units left on line 1. The server settles exactly the gross credit. Omitting `refund` keeps document-only behavior. For a previously issued post-payment note without a refund, use `refundExisting` with `{ invoiceId, noteId: note.id, expectedAmount: note.total, currency: note.currency }` after checking for prior external settlements.

Persist the reviewed input and one key per decision. On timeout reuse both or read the note. A successful request can still return an unresolved attempt. Follow `refund.updated` and read `client.refunds.get(attempt.id)`. Treat `accepted` as provisional. Never automatically repeat a financial request with a new key. Only after reconciling `failed` or `reversed`, authorize another `refundExisting` with `retryOf` set to that last attempt ID and a fresh key. Keep independent refunds and credit-linked refunds separate on each payment.

## Refund reconciliation · 0.10.0

Use [core 024](https://github.com/payrako/self-hosted-core/blob/main/docs/RETURN-RECONCILIATION.md), a server-side client and a live merchant key scoped to `read` and `reconciliation`. Existing keys retain their permissions. Only API-originated payments and billing documents belonging to the merchant are visible. A key with these two permissions cannot issue refunds. Both methods use GET.

```ts
import type { Payrako, RefundReconciliation } from "@payrako/node"

export async function historyForCredit(client: Payrako, creditNoteId: string) {
  const rows: RefundReconciliation[] = []
  let after: string | undefined
  do {
    const page = await client.reconciliation.list({ creditNoteId, limit: 20, after })
    rows.push(...page.data)
    after = page.nextCursor ?? undefined
  } while (after)
  return rows
}

export async function readSettlement(client: Payrako, refundId: string) {
  const row = await client.reconciliation.get(refundId)
  if (!row || row.status !== "matched" || !row.settlement?.bank) {
    return { status: row?.status ?? "missing", issues: row?.issues ?? [] }
  }
  return {
    status: row.status,
    currency: row.currency,
    debit: row.settlement.debit,
    payoutId: row.settlement.payoutId,
    payoutNet: row.settlement.bank.amount,
    bookedOn: row.settlement.bank.date,
    manual: row.settlement.bank.manual
  }
}
```

`reconciliation.list` accepts optional `paymentId`, `invoiceId`, `creditNoteId` and `refundId` UUIDs together, `after` from `nextCursor` and `limit` between 1 and 20. Each refund attempt has its own row. `document_only` means a note has no linked refund. `get` returns null for an absent or inaccessible refund. The merchant response omits bank entry IDs.

Amounts are integer minor units. The debit is the positive magnitude of the refund. The bank amount is the whole net payout and may appear on many rows. Deduplicate by `payoutId` when reporting payouts. Only `matched` confirms all current evidence. Keep `awaiting_provider`, `awaiting_statement` and `awaiting_bank` pending. Inspect `review`, `failed` and `reversed` before any action. Re-read after corrections or delayed PSP events. Never initiate another refund from this projection. If refund case monitoring is enabled, `verifyMerchantEvent` also accepts signed reconciliation events with `data.kind === "refund"`.
