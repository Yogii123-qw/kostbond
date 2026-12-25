import type { EscrowState } from "./escrow.js";
import {
  buildDeadlineRefund,
  buildRelease,
  type PreparedTransaction,
} from "./stellar.js";

export type GuardianAction =
  | { kind: "wait"; reason: string; nextCheckUnix: number }
  | { kind: "prepare-release"; reason: string; transaction: PreparedTransaction }
  | { kind: "prepare-deadline-refund"; reason: string; transaction: PreparedTransaction };

/**
 * The guardian agent holds no secret keys. It reads escrow terms and the
 * current time, then prepares unsigned transactions for humans to sign in
 * their own wallets. It cannot move funds, sign, or submit.
 */
export function guardianNextAction(
  state: EscrowState,
  input: { nowUnix: number; escrowSequence: string; deductionStroops?: bigint },
): GuardianAction {
  const { terms } = state;
  if (state.status === "released" || state.status === "refunded") {
    return {
      kind: "wait",
      reason: `Escrow is already ${state.status}; nothing to prepare.`,
      nextCheckUnix: input.nowUnix,
    };
  }
  if (state.status === "created") {
    return {
      kind: "wait",
      reason: "Deposit has not been funded yet.",
      nextCheckUnix: input.nowUnix,
    };
  }
  if (input.nowUnix > terms.disputeWindowEndUnix) {
    return {
      kind: "prepare-deadline-refund",
      reason:
        "Dispute window has ended. The pre-authorized refund can now be submitted by anyone; it pays the tenant in full.",
      transaction: buildDeadlineRefund(terms, input.escrowSequence),
    };
  }
  if (state.status === "disputed") {
    return {
      kind: "prepare-release",
      reason:
        "Dispute is open. This split needs the arbiter plus one party to sign.",
      transaction: buildRelease(
        terms,
        input.escrowSequence,
        input.deductionStroops ?? 0n,
      ),
    };
  }
  if (input.nowUnix >= terms.leaseEndUnix) {
    return {
      kind: "prepare-release",
      reason:
        "Lease has ended. This release needs tenant and landlord signatures.",
      transaction: buildRelease(
        terms,
        input.escrowSequence,
        input.deductionStroops ?? 0n,
      ),
    };
  }
  return {
    kind: "wait",
    reason: "Lease is still running and no dispute is open.",
    nextCheckUnix: terms.leaseEndUnix,
  };
}

export type GuardianWarningKind =
  | "deposit-not-funded"
  | "rent-due"
  | "lease-end-near"
  | "dispute-window-closing"
  | "refund-claimable"
  | "anchor-not-landed";

export interface GuardianWarning {
  kind: GuardianWarningKind;
  severity: "info" | "warning" | "action";
  dueUnix: number;
  audience: Array<"tenant" | "landlord" | "arbiter">;
  message: string;
}

/**
 * Deterministic deadline warnings computed from escrow state and terms.
 * This prepares a local list only. It sends no notification, holds no keys,
 * and cannot sign, submit, or move funds. A caller that delivers warnings
 * must do so through its own channel and prove delivery itself.
 */
export function guardianWarnings(
  state: EscrowState,
  input: {
    nowUnix: number;
    nextRentDueUnix?: number;
    anchorLanded?: boolean;
    warnWithinSeconds?: number;
  },
): GuardianWarning[] {
  const warnWithin = input.warnWithinSeconds ?? 3 * 24 * 3600;
  if (!Number.isInteger(input.nowUnix) || input.nowUnix < 0) {
    throw new Error("nowUnix must be a non-negative integer");
  }
  if (!Number.isInteger(warnWithin) || warnWithin <= 0) {
    throw new Error("warnWithinSeconds must be a positive integer");
  }
  if (
    input.nextRentDueUnix !== undefined &&
    (!Number.isInteger(input.nextRentDueUnix) || input.nextRentDueUnix < 0)
  ) {
    throw new Error("nextRentDueUnix must be a non-negative integer");
  }
  if (state.status === "released" || state.status === "refunded") return [];
  const { terms } = state;
  const now = input.nowUnix;
  const warnings: GuardianWarning[] = [];
  if (state.status === "created") {
    warnings.push({
      kind: "deposit-not-funded",
      severity: "warning",
      dueUnix: now,
      audience: ["tenant", "landlord"],
      message: "Deposit has not been funded yet. The escrow protects nobody until funding lands.",
    });
  }
  if (
    state.status !== "created" &&
    input.nextRentDueUnix !== undefined &&
    now >= input.nextRentDueUnix - warnWithin &&
    now < terms.leaseEndUnix
  ) {
    warnings.push({
      kind: "rent-due",
      severity: now >= input.nextRentDueUnix ? "action" : "warning",
      dueUnix: input.nextRentDueUnix,
      audience: ["tenant", "landlord"],
      message:
        now >= input.nextRentDueUnix
          ? "Rent is due or overdue. Record the payment with its memo hash once it lands."
          : "Rent falls due inside the warning window.",
    });
  }
  if (
    state.status !== "created" &&
    now < terms.leaseEndUnix &&
    terms.leaseEndUnix - now <= warnWithin
  ) {
    warnings.push({
      kind: "lease-end-near",
      severity: "warning",
      dueUnix: terms.leaseEndUnix,
      audience: ["tenant", "landlord"],
      message: "Lease end is inside the warning window. Agree the deduction before release.",
    });
  }
  if (
    state.status !== "created" &&
    now <= terms.disputeWindowEndUnix &&
    terms.disputeWindowEndUnix - now <= warnWithin
  ) {
    warnings.push({
      kind: "dispute-window-closing",
      severity: "action",
      dueUnix: terms.disputeWindowEndUnix,
      audience: ["tenant", "landlord", "arbiter"],
      message: "Dispute window is closing. After it ends the pre-authorized refund pays the tenant in full.",
    });
  }
  if (state.status !== "created" && now > terms.disputeWindowEndUnix) {
    warnings.push({
      kind: "refund-claimable",
      severity: "action",
      dueUnix: terms.disputeWindowEndUnix,
      audience: ["tenant", "landlord", "arbiter"],
      message: "Dispute window has ended. Anyone can submit the pre-authorized refund.",
    });
  }
  if (input.anchorLanded === false && state.evidenceTimeline.length > 1) {
    warnings.push({
      kind: "anchor-not-landed",
      severity: "info",
      dueUnix: now,
      audience: ["tenant", "landlord", "arbiter"],
      message: "Evidence head hash is not anchored on-chain yet. The timeline is local proof until a party anchor lands.",
    });
  }
  return warnings.sort(
    (a, b) => a.dueUnix - b.dueUnix || a.kind.localeCompare(b.kind),
  );
}
