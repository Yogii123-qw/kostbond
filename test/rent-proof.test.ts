import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  createEscrow,
  fundEscrow,
  recordRent,
  xlmToStroops,
  type EscrowTerms,
} from "../src/escrow.js";
import {
  buildRentProof,
  exportRentProof,
  verifyRentProof,
} from "../src/rent-proof.js";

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

function paidState() {
  let state = fundEscrow(
    createEscrow(terms(), leaseEnd - 120 * day),
    xlmToStroops("100"),
    leaseEnd - 119 * day,
  );
  state = recordRent(state, {
    monthIndex: 1,
    amountStroops: xlmToStroops("50"),
    paidAtUnix: leaseEnd - 90 * day,
    dueAtUnix: leaseEnd - 89 * day,
  });
  state = recordRent(state, {
    monthIndex: 2,
    amountStroops: xlmToStroops("50"),
    paidAtUnix: leaseEnd - 55 * day,
    dueAtUnix: leaseEnd - 59 * day,
  });
  state = recordRent(state, {
    monthIndex: 3,
    amountStroops: xlmToStroops("50"),
    paidAtUnix: leaseEnd - 30 * day,
    dueAtUnix: leaseEnd - 29 * day,
  });
  return state;
}

test("rent proof verifies standalone and against its timeline", () => {
  const state = paidState();
  const proof = buildRentProof(state);
  assert.equal(proof.monthsRecorded, 3);
  assert.equal(proof.monthsOnTime, 2);
  assert.equal(proof.onTimeRatePercent, 67);
  assert.deepEqual(verifyRentProof(proof), {
    ok: true,
    months: 3,
    monthsOnTime: 2,
  });
  assert.equal(verifyRentProof(proof, state.evidenceTimeline).ok, true);
});

test("rent proof rejects a tampered amount, rate, and tenant key", () => {
  const proof = buildRentProof(paidState());
  const amount = structuredClone(proof);
  amount.months[0].amountStroops = "1";
  assert.equal(verifyRentProof(amount).ok, false);
  const rate = structuredClone(proof);
  rate.onTimeRatePercent = 100;
  assert.equal(verifyRentProof(rate).ok, false);
  const tenant = structuredClone(proof);
  tenant.tenantPublicKey = Keypair.random().publicKey();
  assert.equal(verifyRentProof(tenant).ok, false);
});

test("rent proof rejects skipped, duplicated, and reordered months", () => {
  const proof = buildRentProof(paidState());
  const skipped = structuredClone(proof);
  skipped.months.splice(1, 1);
  assert.equal(verifyRentProof(skipped).ok, false);
  const duplicated = structuredClone(proof);
  duplicated.months[1] = { ...duplicated.months[0] };
  assert.equal(verifyRentProof(duplicated).ok, false);
  const reordered = structuredClone(proof);
  [reordered.months[0], reordered.months[1]] = [
    reordered.months[1],
    reordered.months[0],
  ];
  assert.equal(verifyRentProof(reordered).ok, false);
});

test("rent proof rejects a memo hash from another agreement", () => {
  const proof = buildRentProof(paidState());
  const other = structuredClone(proof);
  other.agreementId = "kost-other-room-1";
  assert.equal(verifyRentProof(other).ok, false);
});

test("rent proof rejects a timeline that is not its own", () => {
  const state = paidState();
  const proof = buildRentProof(state);
  const extended = recordRent(state, {
    monthIndex: 4,
    amountStroops: xlmToStroops("50"),
    paidAtUnix: leaseEnd - day,
    dueAtUnix: leaseEnd,
  });
  assert.equal(verifyRentProof(proof, extended.evidenceTimeline).ok, false);
});

test("rent proof export carries hashes and public keys only", () => {
  const state = paidState();
  const exported = exportRentProof(state);
  assert.equal(exported.includes("Wall damage"), false);
  assert.equal(exported.includes("secret"), false);
  const parsed = JSON.parse(exported);
  assert.equal(verifyRentProof(parsed, state.evidenceTimeline).ok, true);
});
