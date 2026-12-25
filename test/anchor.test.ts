import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  addDisputeEvidence,
  createEscrow,
  fundEscrow,
  openDispute,
  resolveDispute,
  xlmToStroops,
  type EscrowTerms,
} from "../src/escrow.js";
import {
  buildEvidenceAnchor,
  parsePrepared,
  verifyEvidenceAnchor,
  EVIDENCE_ANCHOR_DATA_NAME,
} from "../src/stellar.js";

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

function resolvedState(t: EscrowTerms) {
  let state = fundEscrow(
    createEscrow(t, leaseEnd - 90 * 24 * 3600),
    xlmToStroops("100"),
    leaseEnd - 89 * 24 * 3600,
  );
  state = openDispute(state, {
    openedBy: "landlord",
    reason: "Wall damage beyond normal wear",
    nowUnix: leaseEnd + 3600,
  });
  state = addDisputeEvidence(state, {
    actor: "tenant",
    evidenceText: "Move-in photo set recorded by tenant",
    atUnix: leaseEnd + 7200,
  });
  return resolveDispute(state, {
    approvals: ["arbiter", "tenant"],
    deductionStroops: xlmToStroops("5"),
    nowUnix: leaseEnd + 8000,
  });
}

test("anchor carries the timeline head in manageData and stays unsigned", () => {
  const t = terms();
  const state = resolvedState(t);
  const anchor = buildEvidenceAnchor(
    t,
    state.evidenceTimeline,
    t.arbiterPublicKey,
    "11",
  );
  assert.equal(anchor.kind, "evidence-anchor");
  assert.equal(anchor.signatures, 0);
  assert.equal(anchor.sourceAccount, t.arbiterPublicKey);
  const tx = parsePrepared(anchor.xdr);
  assert.equal(tx.operations.length, 1);
  const op = tx.operations[0];
  assert.equal(op.type, "manageData");
  if (op.type === "manageData") {
    assert.equal(op.name, EVIDENCE_ANCHOR_DATA_NAME);
    const head =
      state.evidenceTimeline[state.evidenceTimeline.length - 1].entryHashHex;
    assert.equal(Buffer.from(op.value as Buffer).toString("hex"), head);
  }
  const check = verifyEvidenceAnchor(anchor.xdr, t, state.evidenceTimeline);
  assert.equal(check.ok, true);
});

test("anchor never consumes the escrow sequence", () => {
  const t = terms();
  const state = resolvedState(t);
  assert.throws(
    () =>
      buildEvidenceAnchor(t, state.evidenceTimeline, t.escrowPublicKey, "42"),
    /tenant, landlord, or arbiter/,
  );
  const stranger = Keypair.random().publicKey();
  assert.throws(
    () => buildEvidenceAnchor(t, state.evidenceTimeline, stranger, "1"),
    /tenant, landlord, or arbiter/,
  );
});

test("anchor refuses a broken or empty timeline", () => {
  const t = terms();
  const state = resolvedState(t);
  const tampered = state.evidenceTimeline.map((entry, index) =>
    index === 1 ? { ...entry, atUnix: entry.atUnix + 1 } : entry,
  );
  assert.throws(
    () => buildEvidenceAnchor(t, tampered, t.tenantPublicKey, "3"),
    /broken timeline/,
  );
  assert.throws(
    () => buildEvidenceAnchor(t, [], t.tenantPublicKey, "3"),
    /empty evidence timeline/,
  );
});

test("anchor verification rejects a head from another timeline", () => {
  const t = terms();
  const state = resolvedState(t);
  const anchor = buildEvidenceAnchor(
    t,
    state.evidenceTimeline,
    t.landlordPublicKey,
    "9",
  );
  const shorter = state.evidenceTimeline.slice(0, -1);
  const check = verifyEvidenceAnchor(anchor.xdr, t, shorter);
  assert.equal(check.ok, false);
  if (!check.ok) assert.match(check.reason, /not the timeline head/);
  const garbage = verifyEvidenceAnchor("not-xdr", t, state.evidenceTimeline);
  assert.equal(garbage.ok, false);
});
