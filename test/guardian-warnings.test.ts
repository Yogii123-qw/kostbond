import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { guardianWarnings } from "../src/agent.js";
import {
  createEscrow,
  fundEscrow,
  refundAfterDeadline,
  xlmToStroops,
  type EscrowTerms,
} from "../src/escrow.js";

const leaseEnd = 1_800_000_000;
const day = 24 * 3600;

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
    disputeWindowEndUnix: leaseEnd + 14 * day,
  };
}

function funded() {
  return fundEscrow(createEscrow(terms()), xlmToStroops("100"));
}

test("rent due warning fires inside the window and turns action when overdue", () => {
  const state = funded();
  const upcoming = guardianWarnings(state, {
    nowUnix: leaseEnd - 40 * day,
    nextRentDueUnix: leaseEnd - 38 * day,
  });
  assert.deepEqual(upcoming.map((w) => [w.kind, w.severity]), [["rent-due", "warning"]]);
  const overdue = guardianWarnings(state, {
    nowUnix: leaseEnd - 37 * day,
    nextRentDueUnix: leaseEnd - 38 * day,
  });
  assert.deepEqual(overdue.map((w) => [w.kind, w.severity]), [["rent-due", "action"]]);
  const early = guardianWarnings(state, {
    nowUnix: leaseEnd - 60 * day,
    nextRentDueUnix: leaseEnd - 38 * day,
  });
  assert.deepEqual(early, []);
});

test("lease end and dispute closing warnings respect exact boundaries", () => {
  const state = funded();
  const atLeaseEdge = guardianWarnings(state, { nowUnix: leaseEnd - 3 * day });
  assert.deepEqual(atLeaseEdge.map((w) => w.kind), ["lease-end-near"]);
  const beforeEdge = guardianWarnings(state, { nowUnix: leaseEnd - 3 * day - 1 });
  assert.deepEqual(beforeEdge, []);
  const closing = guardianWarnings(state, { nowUnix: leaseEnd + 14 * day });
  assert.deepEqual(closing.map((w) => w.kind), ["dispute-window-closing"]);
});

test("refund claimable only after the dispute window ends", () => {
  const state = funded();
  const after = guardianWarnings(state, { nowUnix: leaseEnd + 14 * day + 1 });
  assert.deepEqual(after.map((w) => [w.kind, w.severity]), [["refund-claimable", "action"]]);
});

test("unfunded deposit and unlanded anchor warn without claiming delivery", () => {
  const created = createEscrow(terms());
  assert.deepEqual(
    guardianWarnings(created, { nowUnix: leaseEnd - 90 * day }).map((w) => w.kind),
    ["deposit-not-funded"],
  );
  const anchor = guardianWarnings(funded(), {
    nowUnix: leaseEnd - 90 * day,
    anchorLanded: false,
  });
  assert.deepEqual(anchor.map((w) => [w.kind, w.severity]), [["anchor-not-landed", "info"]]);
  assert.match(anchor[0].message, /not anchored on-chain yet/);
  const landed = guardianWarnings(funded(), {
    nowUnix: leaseEnd - 90 * day,
    anchorLanded: true,
  });
  assert.deepEqual(landed, []);
});

test("terminal escrow produces no warnings and order is deterministic", () => {
  const refunded = refundAfterDeadline(funded(), { nowUnix: leaseEnd + 15 * day });
  assert.deepEqual(
    guardianWarnings(refunded, { nowUnix: leaseEnd + 16 * day, anchorLanded: false }),
    [],
  );
  const many = guardianWarnings(funded(), {
    nowUnix: leaseEnd - 2 * day,
    nextRentDueUnix: leaseEnd - 1 * day,
    anchorLanded: false,
  });
  assert.deepEqual(many.map((w) => w.kind), [
    "anchor-not-landed",
    "rent-due",
    "lease-end-near",
  ]);
});

test("invalid warning inputs are rejected", () => {
  const state = funded();
  assert.throws(() => guardianWarnings(state, { nowUnix: -1 }), /nowUnix/);
  assert.throws(
    () => guardianWarnings(state, { nowUnix: leaseEnd, warnWithinSeconds: 0 }),
    /warnWithinSeconds/,
  );
  assert.throws(
    () => guardianWarnings(state, { nowUnix: leaseEnd, nextRentDueUnix: 1.5 }),
    /nextRentDueUnix/,
  );
});
