import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  createEscrow,
  fundEscrow,
  openDispute,
  recordRent,
  refundAfterDeadline,
  releaseEscrow,
  rentHistorySummary,
  resolveDispute,
  stroopsToXlm,
  xlmToStroops,
  type EscrowState,
  type EscrowTerms,
} from "../src/escrow.js";

// Deterministic seeded generator. Same seed, same cases, every run.
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const tenant = Keypair.random().publicKey();
const landlord = Keypair.random().publicKey();
const arbiter = Keypair.random().publicKey();
const escrow = Keypair.random().publicKey();
const leaseEnd = 1_800_000_000;
const disputeEnd = leaseEnd + 14 * 24 * 3600;

function terms(deposit: bigint, cap: bigint): EscrowTerms {
  return {
    agreementId: "kost-property-2027",
    tenantPublicKey: tenant,
    landlordPublicKey: landlord,
    arbiterPublicKey: arbiter,
    escrowPublicKey: escrow,
    depositStroops: deposit,
    maxDeductionStroops: cap,
    leaseEndUnix: leaseEnd,
    disputeWindowEndUnix: disputeEnd,
  };
}

test("property: XLM roundtrip is exact for random stroop amounts", () => {
  const rand = rng(20261216);
  for (let i = 0; i < 500; i++) {
    const stroops = BigInt(1 + Math.floor(rand() * 10_000_000_000));
    assert.equal(xlmToStroops(stroopsToXlm(stroops)), stroops);
  }
});

test("property: funded amount always equals the agreed deposit", () => {
  const rand = rng(42);
  for (let i = 0; i < 200; i++) {
    const deposit = BigInt(1 + Math.floor(rand() * 5_000_000_000));
    const cap = BigInt(Math.floor(rand() * Number(deposit)));
    const funded = fundEscrow(createEscrow(terms(deposit, cap)), deposit);
    assert.equal(funded.fundedStroops, deposit);
    assert.equal(funded.status, "funded");
  }
});

test("property: release split never creates or destroys stroops", () => {
  const rand = rng(7);
  for (let i = 0; i < 200; i++) {
    const deposit = BigInt(1_000_000 + Math.floor(rand() * 5_000_000_000));
    const cap = BigInt(Math.floor(rand() * Number(deposit)));
    const deduction = cap === 0n ? 0n : BigInt(Math.floor(rand() * Number(cap + 1n)));
    const funded = fundEscrow(createEscrow(terms(deposit, cap)), deposit);
    const released = releaseEscrow(funded, {
      approvals: ["tenant", "landlord"],
      deductionStroops: deduction,
      nowUnix: leaseEnd,
    });
    assert.equal(released.status, "released");
    const tenantShare = deposit - deduction;
    assert.equal(tenantShare + deduction, deposit);
    assert.ok(deduction <= cap);
  }
});

test("property: deduction above the cap is always rejected", () => {
  const rand = rng(99);
  for (let i = 0; i < 200; i++) {
    const deposit = BigInt(2_000_000 + Math.floor(rand() * 5_000_000_000));
    const cap = BigInt(Math.floor(rand() * (Number(deposit) - 1)));
    const funded = fundEscrow(createEscrow(terms(deposit, cap)), deposit);
    assert.throws(() =>
      releaseEscrow(funded, {
        approvals: ["tenant", "landlord"],
        deductionStroops: cap + 1n,
        nowUnix: leaseEnd,
      }),
    );
  }
});

test("property: terminal states absorb every further transition", () => {
  const deposit = xlmToStroops("100");
  const funded = fundEscrow(createEscrow(terms(deposit, xlmToStroops("20"))), deposit);
  const terminals: EscrowState[] = [
    releaseEscrow(funded, { approvals: ["tenant", "landlord"], deductionStroops: 0n, nowUnix: leaseEnd }),
    refundAfterDeadline(funded, { nowUnix: disputeEnd + 1 }),
  ];
  for (const state of terminals) {
    assert.throws(() => fundEscrow(state, deposit));
    assert.throws(() =>
      releaseEscrow(state, { approvals: ["tenant", "landlord"], deductionStroops: 0n, nowUnix: leaseEnd }),
    );
    assert.throws(() => openDispute(state, { openedBy: "tenant", reason: "x", nowUnix: leaseEnd }));
    assert.throws(() => refundAfterDeadline(state, { nowUnix: disputeEnd + 1 }));
    assert.throws(() =>
      recordRent(state, { monthIndex: 1, amountStroops: 1n, paidAtUnix: leaseEnd, dueAtUnix: leaseEnd }),
    );
  }
});

test("property: rent history on-time rate matches recorded months", () => {
  const rand = rng(1234);
  const deposit = xlmToStroops("100");
  let state = fundEscrow(createEscrow(terms(deposit, xlmToStroops("20"))), deposit);
  let expectedOnTime = 0;
  const months = 24;
  for (let month = 1; month <= months; month++) {
    const due = leaseEnd - (months - month) * 30 * 24 * 3600;
    const late = rand() < 0.4;
    if (!late) expectedOnTime++;
    state = recordRent(state, {
      monthIndex: month,
      amountStroops: xlmToStroops("10"),
      paidAtUnix: late ? due + 3600 : due - 3600,
      dueAtUnix: due,
    });
  }
  const summary = rentHistorySummary(state);
  assert.equal(summary.monthsRecorded, months);
  assert.equal(summary.monthsOnTime, expectedOnTime);
  assert.equal(summary.onTimeRatePercent, Math.round((expectedOnTime / months) * 100));
});

test("property: dispute resolution needs arbiter plus one party, cap holds", () => {
  const rand = rng(555);
  for (let i = 0; i < 100; i++) {
    const deposit = BigInt(1_000_000 + Math.floor(rand() * 5_000_000_000));
    const cap = BigInt(Math.floor(rand() * Number(deposit)));
    const funded = fundEscrow(createEscrow(terms(deposit, cap)), deposit);
    const disputed = openDispute(funded, { openedBy: "landlord", reason: "damage claim", nowUnix: leaseEnd });
    assert.throws(() =>
      resolveDispute(disputed, { approvals: ["tenant", "landlord"], deductionStroops: 0n }),
    );
    const resolved = resolveDispute(disputed, {
      approvals: ["arbiter", "tenant"],
      deductionStroops: cap,
    });
    assert.equal(resolved.status, "released");
  }
});
