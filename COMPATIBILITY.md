# Compatibility

Target Node 24 LTS and pnpm 11.20.0. The original API contract is 0.1.0. The billing release pairs @payrako/ui 0.8.0 with @payrako/node 0.7.0 and core migration 021. The first supported set is recorded in payrako/self-hosted release.json. Version each repository independently. Add a new contract version for breaking changes, preserve prior consumers during rollout, test mixed versions and document sunset dates before removal.

Version 0.11.0 adds `MerchantEnvironments` and `Payrako.environment`. The `environment` option is optional for existing clients. The SDK sends `Payrako-Environment` based on the key. Include this header in proxy allowlists. Existing server-side callers can omit it. Core migration 025 enables the personal console selector independently. Upgrade core and both console endpoints together when using that feature. Machine clients never receive session credentials or change a console selection.

The additive `verifyLiveEvent` export verifies signed live merchant notifications introduced by core migration 010. The existing sandbox client and `verifyEvent` signature are unchanged.

Core migration 013 adds an optional reconciliation stream. `verifyMerchantEvent` and `isReconciliation` support both streams. `verifyLiveEvent` retains its strict payment and test result type. Keep case alerts off for payment-only integrations. Disable the subscription before reverting a combined receiver.

## Hosted merchant checkout

Core migration 017 adds versioned profiles and session reservations. Apply the migration and upgrade every live writer before activating the merchant or payer routes. Earlier API clients retain their original endpoints. Both web applications pin @payrako/ui 0.8.0. The merchant SDK adds checkout in 0.3.0. For rollback stop admissions, cancel open sessions and reconcile submitted orders before restoring previous images. Keep both tables and all key generations.

## Referenced live refunds

Apply migration 018 before upgrading the live process and dashboard. Existing keys retain their permissions. A new refunds grant is independent of payments. Operator approval and merchant activation both default to off. Upgrade the receiver to verifyAllMerchantEvents before opting into refund.updated. Keep the schema, webhook verification and reconciliation workers until all in-flight operations and deliveries are resolved. The sandbox and payer contracts remain unchanged.

Apply migration 019 and replace all live writers and workers before enabling dispute responses. The console adds a private dispute resource. The merchant API adds four operations requiring an explicit disputes grant. Existing keys and payment, checkout and refund contracts retain their prior semantics. Use verifyMerchantWebhook from the Node SDK 0.5.0 before opting in to dispute.updated. Disable the subscription and drain deliveries before downgrading a receiver. Stop responses and refunds on a live rollback and retain dispute history, reservations, keyrings and delivery state. Older binaries cannot enforce the new refund holds.

## Live subscriptions

Apply 020 before updating all live processes, dashboard and checkout. Leave the operator list empty until verification. Existing keys keep their scopes. Subscription authority requires a separate grant. The hosted checkout and the new subscription link use different bearer prefixes and endpoints. Existing webhook parsers retain their event unions. Use the 0.6.0 verifier `verifySubscriptionWebhook` before opting in to subscription events. Reconcile reserved charges before rolling back. See the [runbook](https://github.com/payrako/self-hosted-core/blob/main/docs/SUBSCRIPTIONS.md).

## Catalog billing

Apply core 021 before starting the live process. Upgrade the dashboard, checkout and SDK before opting into billing. Old API keys receive no new grant. Ordinary subscriptions retain the old creation contract. Billing agreements also appear in subscription reads and signed events. A one-time plan has one cycle and no automatic mandate. Its internal monthly calendar has no renewal. The optional payer billing object discloses trial, price adjustment and invoice summaries. Keep the original payment and subscription handlers. Reconcile each invoice by reference and payment ID. Before rollback suspend admission and stop workers. Keep customer envelopes, numbering, invoices, signing secrets and live vault keys intact. Never run pre-021 scheduling code on enrolled catalog agreements.
