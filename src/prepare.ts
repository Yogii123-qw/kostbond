import { xlmToStroops, type EscrowTerms } from "./escrow.js";
import {
  buildDeadlineRefund,
  buildDeposit,
  buildEscrowSetup,
  buildRelease,
  buildRentPayment,
} from "./stellar.js";

/**
 * Strict validation for the unsigned prepare API. Every field is checked for
 * type and range before any transaction builder runs, so a malformed body is
 * rejected with a plain message instead of a runtime crash. Unknown fields
 * are rejected as well, which keeps a caller from smuggling a second meaning
 * past the reviewer reading the request.
 */

export const PREPARE_KINDS = [
  "setup",
  "deposit",
  "rent",
  "release",
  "deadline-refund",
] as const;
export type PrepareKind = (typeof PREPARE_KINDS)[number];

export interface PrepareBody {
  kind: PrepareKind;
  agreementId: string;
  tenantPublicKey: string;
  landlordPublicKey: string;
  arbiterPublicKey: string;
  escrowPublicKey: string;
  depositXlm: string;
  maxDeductionXlm: string;
  leaseEnd: string;
  disputeWindowEnd: string;
  sequence: string;
  monthIndex?: number;
  rentXlm?: string;
  deductionXlm?: string;
}

const REQUIRED_STRING_FIELDS = [
  "agreementId",
  "tenantPublicKey",
  "landlordPublicKey",
  "arbiterPublicKey",
  "escrowPublicKey",
  "depositXlm",
  "maxDeductionXlm",
  "leaseEnd",
  "disputeWindowEnd",
  "sequence",
] as const;

const OPTIONAL_STRING_FIELDS = ["rentXlm", "deductionXlm"] as const;

const ALLOWED_FIELDS = new Set<string>([
  "kind",
  "monthIndex",
  ...REQUIRED_STRING_FIELDS,
  ...OPTIONAL_STRING_FIELDS,
]);

/** Stellar account sequence numbers are signed 64 bit integers. */
export const MAX_SEQUENCE = 9_223_372_036_854_775_807n;

function requireRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Request body must be a JSON object");
  }
  return value as Record<string, unknown>;
}

function requireString(
  record: Record<string, unknown>,
  field: string,
): string {
  const value = record[field];
  if (typeof value !== "string" || value.trim() === "" || value.length > 256) {
    throw new Error(`${field} must be a non-empty string of at most 256 characters`);
  }
  return value.trim();
}

function optionalString(
  record: Record<string, unknown>,
  field: string,
): string | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "" || value.length > 256) {
    throw new Error(`${field} must be a non-empty string of at most 256 characters when present`);
  }
  return value.trim();
}

export function validatePrepareBody(value: unknown): PrepareBody {
  const record = requireRecord(value);
  for (const field of Object.keys(record)) {
    if (!ALLOWED_FIELDS.has(field)) {
      throw new Error(
        field.length <= 64 ? `Unknown field: ${field}` : "Unknown field",
      );
    }
  }
  const kind = record.kind;
  if (
    typeof kind !== "string" ||
    !(PREPARE_KINDS as readonly string[]).includes(kind)
  ) {
    throw new Error(`kind must be one of: ${PREPARE_KINDS.join(", ")}`);
  }
  const body = { kind: kind as PrepareKind } as PrepareBody;
  for (const field of REQUIRED_STRING_FIELDS) {
    body[field] = requireString(record, field);
  }
  for (const field of OPTIONAL_STRING_FIELDS) {
    const parsed = optionalString(record, field);
    if (parsed !== undefined) body[field] = parsed;
  }
  if (record.monthIndex !== undefined) {
    const monthIndex = record.monthIndex;
    if (
      typeof monthIndex !== "number" ||
      !Number.isInteger(monthIndex) ||
      monthIndex < 1 ||
      monthIndex > 1200
    ) {
      throw new Error("monthIndex must be an integer between 1 and 1200");
    }
    body.monthIndex = monthIndex;
  }
  if (!/^(0|[1-9]\d*)$/.test(body.sequence)) {
    throw new Error("Sequence must be a non-negative integer");
  }
  if (BigInt(body.sequence) >= MAX_SEQUENCE) {
    throw new Error("Sequence is outside the Stellar account range");
  }
  return body;
}

/** Parses an XLM field that may be zero, such as a deduction cap. */
export function xlmFieldToStroops(value: string): bigint {
  if (/^0(\.0{1,7})?$/.test(value)) return 0n;
  return xlmToStroops(value);
}

function toTerms(body: PrepareBody): EscrowTerms {
  const leaseEndUnix = Math.floor(Date.parse(body.leaseEnd) / 1000);
  const disputeWindowEndUnix = Math.floor(
    Date.parse(body.disputeWindowEnd) / 1000,
  );
  if (!Number.isFinite(leaseEndUnix) || !Number.isFinite(disputeWindowEndUnix)) {
    throw new Error("Lease end and dispute window end must be valid dates");
  }
  if (disputeWindowEndUnix <= leaseEndUnix) {
    throw new Error("Dispute window must end after the lease ends");
  }
  return {
    agreementId: body.agreementId,
    tenantPublicKey: body.tenantPublicKey,
    landlordPublicKey: body.landlordPublicKey,
    arbiterPublicKey: body.arbiterPublicKey,
    escrowPublicKey: body.escrowPublicKey,
    depositStroops: xlmToStroops(body.depositXlm),
    maxDeductionStroops: xlmFieldToStroops(body.maxDeductionXlm),
    leaseEndUnix,
    disputeWindowEndUnix,
  };
}

export function prepareFromUnknown(value: unknown): unknown {
  const body = validatePrepareBody(value);
  const terms = toTerms(body);
  switch (body.kind) {
    case "setup": {
      const refund = buildDeadlineRefund(terms, body.sequence);
      const setup = buildEscrowSetup(terms, body.sequence, refund.hashHex);
      return { setup, deadlineRefund: refund };
    }
    case "deposit":
      return buildDeposit(terms, body.sequence);
    case "rent":
      return buildRentPayment(
        terms,
        body.sequence,
        body.monthIndex ?? 1,
        xlmToStroops(body.rentXlm ?? "1"),
      );
    case "release":
      return buildRelease(
        terms,
        body.sequence,
        body.deductionXlm === undefined
          ? 0n
          : xlmFieldToStroops(body.deductionXlm),
      );
    case "deadline-refund":
      return buildDeadlineRefund(terms, body.sequence);
  }
}
