import { createHash } from "node:crypto";
export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const reference = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/;
export function requestKey(
  kind:
    "checkout" | "payment" | "refund" | "dispute" | "subscription" | "billing",
  ref: string,
  value?: string,
) {
  const key =
    value ?? kind + ":" + createHash("sha256").update(ref).digest("hex");
  if (!/^[a-zA-Z0-9_:-]{8,128}$/.test(key))
    throw Error("Invalid Idempotency-Key");
  return key;
}
export function pageQuery(options: {
  limit?: number;
  paymentId?: string;
  after?: string;
  reference?: string;
}) {
  const { paymentId, limit, after, reference: ref } = options;
  if (
    (paymentId !== undefined && !uuid.test(paymentId)) ||
    (after !== undefined && !uuid.test(after)) ||
    (ref !== undefined && !reference.test(ref)) ||
    (limit !== undefined &&
      (!Number.isInteger(limit) || limit < 1 || limit > 50))
  )
    throw Error("Invalid pagination");
  const params = new URLSearchParams();
  if (limit) params.set("limit", String(limit));
  if (after) params.set("after", after);
  if (paymentId) params.set("paymentId", paymentId);
  if (ref) params.set("reference", ref);
  return params.size ? "?" + params : "";
}
