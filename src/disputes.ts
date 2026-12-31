import type { operations } from "./merchant-api";
import { requestKey, pageQuery, reference, uuid } from "./merchant-input";

export type DisputeList = NonNullable<
  operations["listDisputes"]["parameters"]["query"]
>;
export type DisputePage =
  operations["listDisputes"]["responses"][200]["content"]["application/json"];
export type Dispute = DisputePage["data"][number];
export type DisputeDetail =
  operations["getDispute"]["responses"][200]["content"]["application/json"];
export type DisputeRequirements =
  operations["getDisputeRequirements"]["responses"][200]["content"]["application/json"];
export type DisputeResponse =
  operations["respondToDispute"]["requestBody"]["content"]["application/json"];
export type DisputeUpdate = Pick<
  Dispute,
  | "id"
  | "paymentId"
  | "provider"
  | "amount"
  | "currency"
  | "status"
  | "revision"
  | "response"
  | "funds"
  | "dueAt"
>;
type Transport = <T>(
  path: string,
  body?: DisputeResponse,
  key?: string,
) => Promise<T>;
const path = "merchant/disputes";
const code = /^[A-Za-z0-9_-]{1,100}$/;
const states = [
  "inquiry",
  "needs_response",
  "under_review",
  "reversed",
  "accepted",
  "won",
  "lost",
  "closed",
  "review",
];
const funds = ["unreported", "withdrawn", "reinstated"];
const responses = ["none", "unknown", "sent", "failed"];
const providers = ["stripe", "adyen"];
const validRevision = (n: number) => Number.isSafeInteger(n) && n > 0;
const date = (n: string) =>
  typeof n === "string" && Number.isFinite(Date.parse(n));
export function validDispute(e: DisputeUpdate) {
  return (
    !!e &&
    uuid.test(e.id) &&
    uuid.test(e.paymentId) &&
    validRevision(e.revision) &&
    providers.includes(e.provider) &&
    validRevision(e.amount) &&
    ["EUR", "USD"].includes(e.currency) &&
    states.includes(e.status) &&
    responses.includes(e.response) &&
    funds.includes(e.funds) &&
    (e.dueAt === null || date(e.dueAt))
  );
}
function check(r: Dispute) {
  if (
    !validDispute(r) ||
    r.environment !== "live" ||
    typeof r.orderId !== "string" ||
    !reference.test(r.orderId) ||
    !(
      r.reason === null ||
      (typeof r.reason === "string" && code.test(r.reason))
    ) ||
    ![null, "accept", "defend"].includes(r.decision) ||
    !date(r.createdAt) ||
    !date(r.updatedAt)
  )
    throw Error("Invalid dispute");
}
function detail(r: DisputeDetail, id: string) {
  check(r);
  if (
    r.id !== id ||
    !Array.isArray(r.history) ||
    !r.history.length ||
    r.history.some(
      (h, i) =>
        h.revision !== r.revision - i ||
        !states.includes(h.status) ||
        !responses.includes(h.response) ||
        !funds.includes(h.funds) ||
        !date(h.at),
    )
  )
    throw Error("Invalid dispute history");
  return r;
}
function route(id: string) {
  if (!uuid.test(id)) throw Error("Invalid dispute ID");
  return path + "/" + id;
}
function packet(input: DisputeResponse): DisputeResponse {
  if (!input || input.consent !== true || !validRevision(input.revision))
    throw Error("Consent and a current revision are required");
  const { revision, consent, action } = input;
  if (action === "accept") {
    if (
      Object.keys(input).some(
        (k) => !["revision", "consent", "action"].includes(k),
      )
    )
      throw Error("Acceptance cannot include evidence");
    return { revision, consent, action };
  }
  if (
    action !== "defend" ||
    typeof input.reasonCode !== "string" ||
    !code.test(input.reasonCode)
  )
    throw Error("Invalid defense reason");
  const { message, reasonCode, documents } = input;
  if (
    message !== undefined &&
    (typeof message !== "string" || !message.trim() || message.length > 4000)
  )
    throw Error("Invalid response text");
  if (
    documents !== undefined &&
    (!Array.isArray(documents) || documents.length > 6)
  )
    throw Error("Invalid documents");
  let size = 0;
  const files = documents?.map(({ type, content }) => {
    if (
      !code.test(type) ||
      typeof content !== "string" ||
      content.length > 4194304
    )
      throw Error("Invalid attachment");
    const bytes = Buffer.from(content, "base64");
    size += bytes.length;
    if (
      size > 3145728 ||
      bytes.toString("base64") !== content ||
      !(
        (bytes.subarray(0, 5).equals(Buffer.from("%PDF-")) &&
          bytes.subarray(-1024).includes("%%EOF")) ||
        (bytes[0] === 255 &&
          bytes[1] === 216 &&
          bytes[2] === 255 &&
          bytes.at(-2) === 255 &&
          bytes.at(-1) === 217)
      )
    )
      throw Error("Expected base64 PDF or JPEG, 3 MiB total");
    return { type, content };
  });
  return { revision, consent, action, reasonCode, message, documents: files };
}
export class Disputes {
  readonly #send: Transport;
  constructor(send: Transport) {
    this.#send = send;
  }
  async list(query: DisputeList = {}) {
    const params = new URLSearchParams(
      pageQuery({
        paymentId: query.paymentId,
        limit: query.limit,
        after: query.after,
      }),
    );
    if (query.status !== undefined) {
      if (!states.includes(query.status)) throw Error("Invalid status");
      params.set("status", query.status);
    }
    if (query.provider !== undefined) {
      if (!providers.includes(query.provider)) throw Error("Invalid provider");
      params.set("provider", query.provider);
    }
    const page = await this.#send<DisputePage>(
      path + (params.size ? "?" + params : ""),
    );
    if (
      !Array.isArray(page?.data) ||
      (page.nextCursor !== null && !uuid.test(page.nextCursor))
    )
      throw Error("Invalid dispute page");
    for (const r of page.data) {
      check(r);
      if (
        (query.paymentId && query.paymentId !== r.paymentId) ||
        (query.provider && query.provider !== r.provider) ||
        (query.status && query.status !== r.status)
      )
        throw Error("Unexpected dispute");
    }
    return page;
  }
  async get(id: string) {
    return detail(await this.#send<DisputeDetail>(route(id)), id);
  }
  async requirements(id: string) {
    const r = await this.#send<DisputeRequirements>(
      route(id) + "/requirements",
    );
    if (
      !r ||
      !validRevision(r.revision) ||
      typeof r.text !== "boolean" ||
      !validRevision(r.maxPdfBytes) ||
      r.maxPdfBytes > 3145728 ||
      typeof r.accept !== "boolean" ||
      !Array.isArray(r.strategies) ||
      r.strategies.some(
        (s) =>
          !code.test(s.code) ||
          typeof s.satisfied !== "boolean" ||
          !Array.isArray(s.documents) ||
          s.documents.some(
            (d) =>
              !code.test(d.code) ||
              typeof d.available !== "boolean" ||
              ![
                "Required",
                "OneOrMore",
                "AlternativeRequired",
                "Optional",
              ].includes(d.requirement),
          ),
      )
    )
      throw Error("Invalid dispute requirements");
    return r;
  }
  /** Consent is mandatory. Repeat an identical response with the original revision and key after a timeout. */
  async respond(
    id: string,
    input: DisputeResponse,
    options?: { idempotencyKey?: string },
  ) {
    const target = route(id) + "/respond",
      body = packet(input);
    const key = requestKey(
      "dispute",
      id + ":" + body.revision,
      options?.idempotencyKey,
    );
    const r = detail(await this.#send<DisputeDetail>(target, body, key), id);
    if (r.revision <= input.revision) throw Error("Stale dispute response");
    return r;
  }
}
