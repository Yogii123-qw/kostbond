import { createHash } from "node:crypto";
import {
  appendEvidence,
  hashEvidencePayload,
  type EvidenceTimeline,
} from "./evidence.js";

export type PartyRole = "tenant" | "landlord" | "arbiter";
export type EscrowStatus =
  | "created"
  | "funded"
  | "released"
  | "disputed"
  | "refunded";

export interface EscrowTerms {
  agreementId: string;
  tenantPublicKey: string;
  landlordPublicKey: string;
  arbiterPublicKey: string;
  escrowPublicKey: string;
  depositStroops: bigint;
  maxDeductionStroops: bigint;
  leaseEndUnix: number;
  disputeWindowEndUnix: number;
}

export interface RentRecord {
  monthIndex: number;
  amountStroops: bigint;
  paidAtUnix: number;
  onTime: boolean;
  memoHashHex: string;
}

export interface EscrowState {
  terms: EscrowTerms;
  status: EscrowStatus;
  fundedStroops: bigint;
  rentRecords: RentRecord[];
  disputeReasonHashHex: string | null;
  evidenceTimeline: EvidenceTimeline;
}

const STROOPS_PER_XLM = 10_000_000n;

export function xlmToStroops(value: string): bigint {
  if (!/^(0|[1-9]\d*)(\.\d{1,7})?$/.test(value)) {
    throw new Error(`Invalid XLM amount: ${value}`);
  }
  const [whole, fraction = ""] = value.split(".");
  const stroops =
    BigInt(whole) * STROOPS_PER_XLM +
    BigInt(fraction.padEnd(7, "0") || "0");
  if (stroops <= 0n) throw new Error("Amount must be greater than zero");
  if (stroops > 9_223_372_036_854_775_807n) {
    throw new Error("Amount exceeds the Stellar int64 stroop range");
  }
  return stroops;
}

export function stroopsToXlm(stroops: bigint): string {
  if (stroops < 0n) throw new Error("Stroops cannot be negative");
  const whole = stroops / STROOPS_PER_XLM;
  const fraction = (stroops % STROOPS_PER_XLM)
    .toString()
    .padStart(7, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function agreementMemoHash(agreementId: string): Buffer {
  if (!agreementId.trim()) throw new Error("agreementId is required");
  if (agreementId.length > 128) {
    throw new Error("agreementId must be at most 128 characters");
  }
  return createHash("sha256").update(`kostbond:${agreementId}`).digest();
}

export function rentMemoHash(agreementId: string, monthIndex: number): Buffer {
  if (!Number.isInteger(monthIndex) || monthIndex < 1) {
    throw new Error("monthIndex must be a positive integer");
  }
  return createHash("sha256")
    .update(`kostbond:${agreementId}:rent:${monthIndex}`)
    .digest();
}

function termsPayloadHash(terms: EscrowTerms): string {
  return hashEvidencePayload(
    JSON.stringify([
      terms.agreementId,
      terms.tenantPublicKey,
      terms.landlordPublicKey,
      terms.arbiterPublicKey,
      terms.escrowPublicKey,
      terms.depositStroops.toString(),
      terms.maxDeductionStroops.toString(),
      terms.leaseEndUnix,
      terms.disputeWindowEndUnix,
    ]),
  );
}

function lastEvidenceUnix(state: EscrowState): number {
  return state.evidenceTimeline[state.evidenceTimeline.length - 1]?.atUnix ?? 0;
}

export function createEscrow(terms: EscrowTerms, createdAtUnix = 0): EscrowState {
  const keys = [
    terms.tenantPublicKey,
    terms.landlordPublicKey,
    terms.arbiterPublicKey,
    terms.escrowPublicKey,
  ];
  if (new Set(keys).size !== keys.length) {
    throw new Error("All four public keys must be distinct");
  }
  if (terms.depositStroops <= 0n) throw new Error("Deposit must be positive");
  if (
    terms.maxDeductionStroops < 0n ||
    terms.maxDeductionStroops > terms.depositStroops
  ) {
    throw new Error("Maximum deduction must be between zero and the deposit");
  }
  if (terms.disputeWindowEndUnix <= terms.leaseEndUnix) {
    throw new Error("Dispute window must end after the lease ends");
  }
  return {
    terms,
    status: "created",
    fundedStroops: 0n,
    rentRecords: [],
    disputeReasonHashHex: null,
    evidenceTimeline: appendEvidence([], {
      agreementId: terms.agreementId,
      kind: "terms-fixed",
      actor: "system",
      atUnix: createdAtUnix,
      payloadHashHex: termsPayloadHash(terms),
    }),
  };
}

function requireStatus(state: EscrowState, allowed: EscrowStatus[]): void {
  if (!allowed.includes(state.status)) {
    throw new Error(
      `Illegal transition from ${state.status}; expected ${allowed.join(" or ")}`,
    );
  }
}

export function fundEscrow(
  state: EscrowState,
  amountStroops: bigint,
  fundedAtUnix?: number,
): EscrowState {
  requireStatus(state, ["created"]);
  if (amountStroops !== state.terms.depositStroops) {
    throw new Error("Funding amount must equal the agreed deposit exactly");
  }
  return {
    ...state,
    status: "funded",
    fundedStroops: amountStroops,
    evidenceTimeline: appendEvidence(state.evidenceTimeline, {
      agreementId: state.terms.agreementId,
      kind: "deposit-funded",
      actor: "tenant",
      atUnix: fundedAtUnix ?? lastEvidenceUnix(state),
      payloadHashHex: hashEvidencePayload(`deposit:${amountStroops.toString()}`),
    }),
  };
}

export function recordRent(
  state: EscrowState,
  input: { monthIndex: number; amountStroops: bigint; paidAtUnix: number; dueAtUnix: number },
): EscrowState {
  requireStatus(state, ["funded", "disputed"]);
  const expectedMonth = state.rentRecords.length + 1;
  if (input.monthIndex !== expectedMonth) {
    throw new Error(`Rent months must be recorded in order; expected ${expectedMonth}`);
  }
  if (input.amountStroops <= 0n) throw new Error("Rent amount must be positive");
  if (
    !Number.isInteger(input.paidAtUnix) || input.paidAtUnix < 0 ||
    !Number.isInteger(input.dueAtUnix) || input.dueAtUnix < 0
  ) {
    throw new Error("Rent times must be non-negative integers");
  }
  const lastRent = state.rentRecords[state.rentRecords.length - 1];
  if (lastRent && input.paidAtUnix < lastRent.paidAtUnix) {
    throw new Error("Rent paid time cannot move backwards");
  }
  const record: RentRecord = {
    monthIndex: input.monthIndex,
    amountStroops: input.amountStroops,
    paidAtUnix: input.paidAtUnix,
    onTime: input.paidAtUnix <= input.dueAtUnix,
    memoHashHex: rentMemoHash(state.terms.agreementId, input.monthIndex).toString("hex"),
  };
  return {
    ...state,
    rentRecords: [...state.rentRecords, record],
    evidenceTimeline: appendEvidence(state.evidenceTimeline, {
      agreementId: state.terms.agreementId,
      kind: "rent-recorded",
      actor: "tenant",
      atUnix: Math.max(input.paidAtUnix, lastEvidenceUnix(state)),
      payloadHashHex: record.memoHashHex,
    }),
  };
}

function requireTwoDistinctApprovals(
  approvals: PartyRole[],
  rule: (roles: Set<PartyRole>) => boolean,
  message: string,
): void {
  const roles = new Set(approvals);
  if (roles.size < 2 || !rule(roles)) throw new Error(message);
}

export function releaseEscrow(
  state: EscrowState,
  input: { approvals: PartyRole[]; deductionStroops: bigint; nowUnix: number },
): EscrowState {
  requireStatus(state, ["funded"]);
  requireTwoDistinctApprovals(
    input.approvals,
    (roles) => roles.has("tenant") && roles.has("landlord"),
    "Normal release requires tenant and landlord approval",
  );
  if (input.deductionStroops < 0n) throw new Error("Deduction cannot be negative");
  if (input.deductionStroops > state.terms.maxDeductionStroops) {
    throw new Error("Deduction exceeds the maximum agreed before funding");
  }
  if (input.nowUnix < state.terms.leaseEndUnix && input.deductionStroops > 0n) {
    throw new Error("A deduction before lease end requires the dispute path");
  }
  return {
    ...state,
    status: "released",
    evidenceTimeline: appendEvidence(state.evidenceTimeline, {
      agreementId: state.terms.agreementId,
      kind: "released",
      actor: "landlord",
      atUnix: Math.max(input.nowUnix, lastEvidenceUnix(state)),
      payloadHashHex: hashEvidencePayload(
        `release:${[...input.approvals].sort().join(",")}:${input.deductionStroops.toString()}`,
      ),
    }),
  };
}

export function openDispute(
  state: EscrowState,
  input: { openedBy: PartyRole; reason: string; nowUnix: number },
): EscrowState {
  requireStatus(state, ["funded"]);
  if (input.openedBy === "arbiter") {
    throw new Error("The arbiter cannot open a dispute");
  }
  if (!input.reason.trim()) throw new Error("Dispute reason is required");
  if (input.nowUnix > state.terms.disputeWindowEndUnix) {
    throw new Error("Dispute window has closed");
  }
  const disputeReasonHashHex = createHash("sha256")
    .update(input.reason)
    .digest("hex");
  return {
    ...state,
    status: "disputed",
    disputeReasonHashHex,
    evidenceTimeline: appendEvidence(state.evidenceTimeline, {
      agreementId: state.terms.agreementId,
      kind: "dispute-opened",
      actor: input.openedBy,
      atUnix: Math.max(input.nowUnix, lastEvidenceUnix(state)),
      payloadHashHex: disputeReasonHashHex,
    }),
  };
}

export function addDisputeEvidence(
  state: EscrowState,
  input: { actor: PartyRole; evidenceText: string; atUnix: number },
): EscrowState {
  requireStatus(state, ["disputed"]);
  return {
    ...state,
    evidenceTimeline: appendEvidence(state.evidenceTimeline, {
      agreementId: state.terms.agreementId,
      kind: "dispute-evidence",
      actor: input.actor,
      atUnix: input.atUnix,
      payloadHashHex: hashEvidencePayload(input.evidenceText),
    }),
  };
}

export function resolveDispute(
  state: EscrowState,
  input: { approvals: PartyRole[]; deductionStroops: bigint; nowUnix?: number },
): EscrowState {
  requireStatus(state, ["disputed"]);
  requireTwoDistinctApprovals(
    input.approvals,
    (roles) =>
      roles.has("arbiter") && (roles.has("tenant") || roles.has("landlord")),
    "Dispute resolution requires the arbiter plus one party",
  );
  if (
    input.deductionStroops < 0n ||
    input.deductionStroops > state.terms.maxDeductionStroops
  ) {
    throw new Error("Deduction exceeds the maximum agreed before funding");
  }
  return {
    ...state,
    status: "released",
    evidenceTimeline: appendEvidence(state.evidenceTimeline, {
      agreementId: state.terms.agreementId,
      kind: "dispute-resolved",
      actor: "arbiter",
      atUnix: Math.max(input.nowUnix ?? 0, lastEvidenceUnix(state)),
      payloadHashHex: hashEvidencePayload(
        `resolve:${[...input.approvals].sort().join(",")}:${input.deductionStroops.toString()}`,
      ),
    }),
  };
}

export function refundAfterDeadline(
  state: EscrowState,
  input: { nowUnix: number },
): EscrowState {
  requireStatus(state, ["funded", "disputed"]);
  if (input.nowUnix <= state.terms.disputeWindowEndUnix) {
    throw new Error("Deadline refund is not available before the dispute window ends");
  }
  return {
    ...state,
    status: "refunded",
    evidenceTimeline: appendEvidence(state.evidenceTimeline, {
      agreementId: state.terms.agreementId,
      kind: "deadline-refunded",
      actor: "guardian",
      atUnix: Math.max(input.nowUnix, lastEvidenceUnix(state)),
      payloadHashHex: hashEvidencePayload(
        `refund:${state.terms.depositStroops.toString()}`,
      ),
    }),
  };
}

export function rentHistorySummary(state: EscrowState): {
  monthsRecorded: number;
  monthsOnTime: number;
  onTimeRatePercent: number | null;
} {
  const monthsRecorded = state.rentRecords.length;
  const monthsOnTime = state.rentRecords.filter((r) => r.onTime).length;
  return {
    monthsRecorded,
    monthsOnTime,
    onTimeRatePercent:
      monthsRecorded === 0
        ? null
        : Math.round((monthsOnTime / monthsRecorded) * 100),
  };
}
