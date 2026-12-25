import { createHash } from "node:crypto";
import {
  rentHistorySummary,
  rentMemoHash,
  type EscrowState,
} from "./escrow.js";
import {
  verifyEvidenceTimeline,
  type EvidenceTimeline,
} from "./evidence.js";

export interface RentProofMonth {
  monthIndex: number;
  amountStroops: string;
  paidAtUnix: number;
  onTime: boolean;
  memoHashHex: string;
  timelineSeq: number;
  entryHashHex: string;
}

export interface RentProof {
  format: "kostbond-rent-proof-v1";
  agreementId: string;
  tenantPublicKey: string;
  months: RentProofMonth[];
  monthsRecorded: number;
  monthsOnTime: number;
  onTimeRatePercent: number | null;
  timelineHeadHashHex: string | null;
  proofHashHex: string;
}

const HEX64 = /^[0-9a-f]{64}$/;

function proofHash(proof: Omit<RentProof, "proofHashHex">): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "kostbond-rent-proof-v1",
        proof.agreementId,
        proof.tenantPublicKey,
        proof.months,
        proof.monthsRecorded,
        proof.monthsOnTime,
        proof.onTimeRatePercent,
        proof.timelineHeadHashHex,
      ]),
    )
    .digest("hex");
}

/**
 * Portable rent history a tenant can hand to the next landlord. Each month
 * carries the rent memo hash for the agreement and the evidence timeline
 * entry that recorded it, so a verifier can recompute every link. The proof
 * carries no signature and does not prove a payment landed on-chain. It
 * proves the records are internally consistent and bound to this agreement
 * and timeline head. On-chain proof joins once rent transactions land.
 */
export function buildRentProof(state: EscrowState): RentProof {
  const chain = verifyEvidenceTimeline(
    state.evidenceTimeline,
    state.terms.agreementId,
  );
  if (!chain.ok) {
    throw new Error(
      `Refusing to build rent proof from a broken timeline at seq ${chain.atSeq}: ${chain.reason}`,
    );
  }
  const rentEntries = state.evidenceTimeline.filter(
    (entry) => entry.kind === "rent-recorded",
  );
  if (rentEntries.length !== state.rentRecords.length) {
    throw new Error("Rent records and timeline rent entries do not match");
  }
  const months = state.rentRecords.map((record, index) => {
    const entry = rentEntries[index];
    if (entry.payloadHashHex !== record.memoHashHex) {
      throw new Error("Rent record memo hash does not match its timeline entry");
    }
    return {
      monthIndex: record.monthIndex,
      amountStroops: record.amountStroops.toString(),
      paidAtUnix: record.paidAtUnix,
      onTime: record.onTime,
      memoHashHex: record.memoHashHex,
      timelineSeq: entry.seq,
      entryHashHex: entry.entryHashHex,
    };
  });
  const summary = rentHistorySummary(state);
  const unsigned: Omit<RentProof, "proofHashHex"> = {
    format: "kostbond-rent-proof-v1",
    agreementId: state.terms.agreementId,
    tenantPublicKey: state.terms.tenantPublicKey,
    months,
    monthsRecorded: summary.monthsRecorded,
    monthsOnTime: summary.monthsOnTime,
    onTimeRatePercent: summary.onTimeRatePercent,
    timelineHeadHashHex: chain.headHashHex,
  };
  return { ...unsigned, proofHashHex: proofHash(unsigned) };
}

export type RentProofVerification =
  | { ok: true; months: number; monthsOnTime: number }
  | { ok: false; reason: string };

export function verifyRentProof(
  proof: RentProof,
  timeline?: EvidenceTimeline,
): RentProofVerification {
  if (proof.format !== "kostbond-rent-proof-v1") {
    return { ok: false, reason: "Unknown rent proof format" };
  }
  if (!proof.agreementId?.trim() || proof.agreementId.length > 128) {
    return { ok: false, reason: "Agreement ID is missing or too long" };
  }
  if (!Array.isArray(proof.months)) {
    return { ok: false, reason: "Months must be a list" };
  }
  let monthsOnTime = 0;
  let prevPaidAt = 0;
  for (let index = 0; index < proof.months.length; index += 1) {
    const month = proof.months[index];
    if (month.monthIndex !== index + 1) {
      return { ok: false, reason: "Rent months are not contiguous from 1" };
    }
    if (!/^[1-9]\d*$/.test(month.amountStroops)) {
      return { ok: false, reason: "Rent amount must be a positive integer" };
    }
    if (!Number.isInteger(month.paidAtUnix) || month.paidAtUnix < prevPaidAt) {
      return { ok: false, reason: "Paid time moves backwards" };
    }
    if (typeof month.onTime !== "boolean") {
      return { ok: false, reason: "On-time flag must be a boolean" };
    }
    const expectedMemo = rentMemoHash(
      proof.agreementId,
      month.monthIndex,
    ).toString("hex");
    if (month.memoHashHex !== expectedMemo) {
      return { ok: false, reason: "Memo hash does not recompute" };
    }
    if (!HEX64.test(month.entryHashHex)) {
      return { ok: false, reason: "Entry hash is malformed" };
    }
    if (month.onTime) monthsOnTime += 1;
    prevPaidAt = month.paidAtUnix;
  }
  if (proof.monthsRecorded !== proof.months.length) {
    return { ok: false, reason: "Recorded month count does not match" };
  }
  if (proof.monthsOnTime !== monthsOnTime) {
    return { ok: false, reason: "On-time month count does not match" };
  }
  const expectedRate =
    proof.months.length === 0
      ? null
      : Math.round((monthsOnTime / proof.months.length) * 100);
  if (proof.onTimeRatePercent !== expectedRate) {
    return { ok: false, reason: "On-time rate does not match" };
  }
  if (proof.proofHashHex !== proofHash(proof)) {
    return { ok: false, reason: "Proof hash does not recompute" };
  }
  if (timeline) {
    const chain = verifyEvidenceTimeline(timeline, proof.agreementId);
    if (!chain.ok) {
      return { ok: false, reason: `Timeline is broken at seq ${chain.atSeq}` };
    }
    if (chain.headHashHex !== proof.timelineHeadHashHex) {
      return { ok: false, reason: "Timeline head does not match the proof" };
    }
    const rentEntries = timeline.filter(
      (entry) => entry.kind === "rent-recorded",
    );
    if (rentEntries.length !== proof.months.length) {
      return { ok: false, reason: "Timeline rent entries do not match" };
    }
    for (let index = 0; index < proof.months.length; index += 1) {
      const month = proof.months[index];
      const entry = rentEntries[index];
      if (
        entry.seq !== month.timelineSeq ||
        entry.entryHashHex !== month.entryHashHex ||
        entry.payloadHashHex !== month.memoHashHex
      ) {
        return { ok: false, reason: "Month does not match its timeline entry" };
      }
    }
  }
  return { ok: true, months: proof.months.length, monthsOnTime };
}

export function exportRentProof(state: EscrowState): string {
  return JSON.stringify(buildRentProof(state), null, 2);
}
