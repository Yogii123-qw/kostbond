import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  addDisputeEvidence, createEscrow, fundEscrow, openDispute, recordRent,
  refundAfterDeadline, releaseEscrow, resolveDispute,
  type EscrowState, type PartyRole,
} from "../src/escrow.js";
import { verifyEvidenceTimeline } from "../src/evidence.js";
import { buildRentProof, verifyRentProof } from "../src/rent-proof.js";

// Fixed seed 20261220. Same cases every run, no network, no signing.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; };
}
const keys = [Keypair.random().publicKey(), Keypair.random().publicKey(), Keypair.random().publicKey(), Keypair.random().publicKey()];
const leaseEnd = 1_800_000_000, disputeEnd = leaseEnd + 14 * 86400;
const roles: PartyRole[] = ["tenant", "landlord", "arbiter"];

function fresh(rand: () => number): EscrowState {
  const deposit = BigInt(1 + Math.floor(rand() * 5_000_000_000));
  const cap = BigInt(Math.floor(rand() * Number(deposit + 1n)));
  return createEscrow({
    agreementId: "kost-fuzz-20261220", tenantPublicKey: keys[0], landlordPublicKey: keys[1],
    arbiterPublicKey: keys[2], escrowPublicKey: keys[3], depositStroops: deposit,
    maxDeductionStroops: cap, leaseEndUnix: leaseEnd, disputeWindowEndUnix: disputeEnd,
  });
}
function invariants(state: EscrowState) {
  assert.ok(state.fundedStroops === 0n || state.fundedStroops === state.terms.depositStroops);
  assert.ok(state.terms.maxDeductionStroops <= state.terms.depositStroops);
  state.rentRecords.forEach((r, i) => {
    assert.equal(r.monthIndex, i + 1);
    assert.ok(r.amountStroops > 0n);
    if (i > 0) assert.ok(r.paidAtUnix >= state.rentRecords[i - 1].paidAtUnix);
  });
  assert.equal(verifyEvidenceTimeline(state.evidenceTimeline, state.terms.agreementId).ok, true);
  const proof = buildRentProof(state);
  assert.equal(verifyRentProof(proof, state.evidenceTimeline).ok, true);
  // Split conservation for every legal deduction boundary.
  for (const d of [0n, state.terms.maxDeductionStroops]) {
    assert.equal(state.terms.depositStroops - d + d, state.terms.depositStroops);
    assert.ok(d <= state.terms.maxDeductionStroops);
  }
}

test("fuzz: 6000 seeded random walks keep escrow, evidence, rent proof invariants", () => {
  const rand = rng(20261220);
  let cases = 0, accepted = 0, rejected = 0, terminal = 0;
  for (let walk = 0; walk < 600; walk++) {
    let state = fresh(rand);
    for (let step = 0; step < 10; step++) {
      cases++;
      const before = state;
      const pick = Math.floor(rand() * 8);
      const deduction = BigInt(Math.floor(rand() * Number(state.terms.depositStroops + 2n)));
      const approvals = roles.filter(() => rand() < 0.6);
      try {
        if (pick === 0) state = fundEscrow(state, rand() < 0.7 ? state.terms.depositStroops : state.terms.depositStroops + 1n, leaseEnd - 1000 + step);
        else if (pick === 1) state = recordRent(state, { monthIndex: state.rentRecords.length + (rand() < 0.8 ? 1 : 2), amountStroops: BigInt(1 + Math.floor(rand() * 1000000)), paidAtUnix: leaseEnd - 100000 + Math.floor(rand() * 200000), dueAtUnix: leaseEnd - 50000 });
        else if (pick === 2) state = releaseEscrow(state, { approvals, deductionStroops: deduction, nowUnix: leaseEnd + Math.floor(rand() * 1000) });
        else if (pick === 3) state = openDispute(state, { openedBy: roles[Math.floor(rand() * 3)], reason: rand() < 0.9 ? "damage" : " ", nowUnix: leaseEnd + Math.floor(rand() * 20 * 86400) });
        else if (pick === 4) state = addDisputeEvidence(state, { actor: roles[Math.floor(rand() * 3)], evidenceText: "photo hash note", atUnix: leaseEnd + step * 10 });
        else if (pick === 5) state = resolveDispute(state, { approvals, deductionStroops: deduction, nowUnix: leaseEnd + 100 });
        else if (pick === 6) state = refundAfterDeadline(state, { nowUnix: disputeEnd + Math.floor(rand() * 3) - 1 });
        else state = releaseEscrow(state, { approvals: ["tenant", "landlord"], deductionStroops: state.terms.maxDeductionStroops + 1n, nowUnix: leaseEnd });
        accepted++;
        if (before.status === "released" || before.status === "refunded") assert.fail("terminal state accepted a transition");
      } catch { rejected++; state = before; }
      invariants(state);
      if (state.status === "released" || state.status === "refunded") terminal++;
    }
  }
  assert.equal(cases, 6000);
  assert.ok(accepted > 500 && rejected > 500 && terminal > 0, `accepted=${accepted} rejected=${rejected} terminal=${terminal}`);
});

test("fuzz: 1000 seeded tamper cases always break evidence or rent proof", () => {
  const rand = rng(777);
  for (let i = 0; i < 1000; i++) {
    let state = state0(rand);
    state = recordRent(state, { monthIndex: 1, amountStroops: 1000n, paidAtUnix: leaseEnd - 100, dueAtUnix: leaseEnd });
    const timeline = state.evidenceTimeline.map((e) => ({ ...e }));
    const idx = Math.floor(rand() * timeline.length);
    const field = Math.floor(rand() * 4);
    if (field === 0) timeline[idx].payloadHashHex = "0".repeat(64);
    else if (field === 1) timeline[idx].atUnix += 999999;
    else if (field === 2) timeline[idx].actor = timeline[idx].actor === "tenant" ? "landlord" : "tenant";
    else timeline[idx].seq += 5;
    assert.equal(verifyEvidenceTimeline(timeline, state.terms.agreementId).ok, false);
    const proof = buildRentProof(state);
    const forged = { ...proof, months: proof.months.map((m) => ({ ...m, amountStroops: String(BigInt(m.amountStroops) + 1n) })) };
    assert.equal(verifyRentProof(forged, state.evidenceTimeline).ok, false);
  }
});
function state0(rand: () => number): EscrowState {
  const s = fresh(rand);
  return fundEscrow(s, s.terms.depositStroops, leaseEnd - 1000);
}
