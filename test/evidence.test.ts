import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  addDisputeEvidence,
  createEscrow,
  fundEscrow,
  openDispute,
  recordRent,
  resolveDispute,
  xlmToStroops,
  type EscrowTerms,
} from "../src/escrow.js";
import {
  appendEvidence,
  exportEvidenceTimeline,
  hashEvidencePayload,
  verifyEvidenceTimeline,
} from "../src/evidence.js";

const leaseEnd = 1_800_000_000;
const disputeEnd = leaseEnd + 14 * 24 * 3600;

function terms(): EscrowTerms {
  return {
    agreementId: "kost-melati-room-12-2027",
    tenantPublicKey: Keypair.random().publicKey(),
    landlordPublicKey: Keypair.random().publicKey(),
    arbiterPublicKey: Keypair.random().publicKey(),
    escrowPublicKey: Keypair.random().publicKey(),
    depositStroops: xlmToStroops("100"),
    maxDeductionStroops: xlmToStroops("20"),
    leaseEndUnix: leaseEnd,
    disputeWindowEndUnix: disputeEnd,
  };
}

function disputedState() {
  let state = fundEscrow(createEscrow(terms(), leaseEnd - 90 * 24 * 3600), xlmToStroops("100"), leaseEnd - 89 * 24 * 3600);
  state = recordRent(state, {
    monthIndex: 1,
    amountStroops: xlmToStroops("50"),
    paidAtUnix: leaseEnd - 60 * 24 * 3600,
    dueAtUnix: leaseEnd - 59 * 24 * 3600,
  });
  state = openDispute(state, {
    openedBy: "landlord",
    reason: "Wall damage beyond normal wear",
    nowUnix: leaseEnd + 3600,
  });
  state = addDisputeEvidence(state, {
    actor: "landlord",
    evidenceText: "Move-out photo set hash recorded by landlord",
    atUnix: leaseEnd + 7200,
  });
  state = addDisputeEvidence(state, {
    actor: "tenant",
    evidenceText: "Move-in photo set hash recorded by tenant",
    atUnix: leaseEnd + 7300,
  });
  return state;
}

test("evidence chain verifies across the full dispute path and exports hashes only", () => {
  const resolved = resolveDispute(disputedState(), {
    approvals: ["arbiter", "tenant"],
    deductionStroops: xlmToStroops("5"),
    nowUnix: leaseEnd + 8000,
  });
  const check = verifyEvidenceTimeline(
    resolved.evidenceTimeline,
    "kost-melati-room-12-2027",
  );
  assert.equal(check.ok, true);
  if (check.ok) assert.equal(check.entries, 7);
  const exported = exportEvidenceTimeline(resolved.evidenceTimeline);
  assert.equal(exported.includes("Wall damage"), false);
  assert.equal(exported.includes("Move-out photo"), false);
  assert.equal(exported.includes("kostbond-evidence-v1"), true);
});

test("evidence chain detects a tampered payload hash", () => {
  const state = disputedState();
  const tampered = state.evidenceTimeline.map((entry, index) =>
    index === 3 ? { ...entry, payloadHashHex: hashEvidencePayload("forged") } : entry,
  );
  const check = verifyEvidenceTimeline(tampered);
  assert.equal(check.ok, false);
  if (!check.ok) assert.equal(check.atSeq, 4);
  assert.throws(() => exportEvidenceTimeline(tampered));
});

test("evidence chain detects reordered and duplicated entries", () => {
  const timeline = disputedState().evidenceTimeline;
  const reordered = [...timeline];
  [reordered[4], reordered[5]] = [reordered[5], reordered[4]];
  assert.equal(verifyEvidenceTimeline(reordered).ok, false);
  const duplicated = [...timeline.slice(0, 3), timeline[2], ...timeline.slice(3)];
  assert.equal(verifyEvidenceTimeline(duplicated).ok, false);
});

test("evidence append rejects backwards time and wrong agreement", () => {
  const timeline = disputedState().evidenceTimeline;
  assert.throws(() =>
    appendEvidence(timeline, {
      agreementId: "kost-melati-room-12-2027",
      kind: "dispute-evidence",
      actor: "tenant",
      atUnix: leaseEnd,
      payloadHashHex: hashEvidencePayload("late but backdated"),
    }),
  );
  assert.throws(() =>
    appendEvidence(timeline, {
      agreementId: "another-agreement",
      kind: "dispute-evidence",
      actor: "tenant",
      atUnix: leaseEnd + 9000,
      payloadHashHex: hashEvidencePayload("wrong agreement"),
    }),
  );
  assert.equal(
    verifyEvidenceTimeline(timeline, "another-agreement").ok,
    false,
  );
});

test("dispute evidence requires an open dispute and a party actor", () => {
  const funded = fundEscrow(createEscrow(terms()), xlmToStroops("100"));
  assert.throws(() =>
    addDisputeEvidence(funded, {
      actor: "tenant",
      evidenceText: "too early",
      atUnix: leaseEnd,
    }),
  );
  const disputed = disputedState();
  assert.throws(() =>
    appendEvidence(disputed.evidenceTimeline, {
      agreementId: "kost-melati-room-12-2027",
      kind: "dispute-evidence",
      actor: "guardian",
      atUnix: leaseEnd + 9000,
      payloadHashHex: hashEvidencePayload("guardian cannot testify"),
    }),
  );
  assert.throws(() =>
    addDisputeEvidence(disputed, {
      actor: "tenant",
      evidenceText: "   ",
      atUnix: leaseEnd + 9000,
    }),
  );
});

test("evidence head hash is deterministic for identical inputs", () => {
  const build = () => {
    let timeline = appendEvidence([], {
      agreementId: "agreement-a",
      kind: "terms-fixed",
      actor: "system",
      atUnix: 100,
      payloadHashHex: hashEvidencePayload("terms"),
    });
    timeline = appendEvidence(timeline, {
      agreementId: "agreement-a",
      kind: "dispute-opened",
      actor: "tenant",
      atUnix: 200,
      payloadHashHex: hashEvidencePayload("reason"),
    });
    return timeline;
  };
  assert.deepEqual(build(), build());
  assert.notEqual(
    build()[1].entryHashHex,
    appendEvidence(build().slice(0, 1), {
      agreementId: "agreement-a",
      kind: "dispute-opened",
      actor: "landlord",
      atUnix: 200,
      payloadHashHex: hashEvidencePayload("reason"),
    })[1].entryHashHex,
  );
});
