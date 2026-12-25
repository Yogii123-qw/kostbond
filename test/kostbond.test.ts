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
  type EscrowTerms,
} from "../src/escrow.js";
import {
  buildDeadlineRefund,
  buildDeposit,
  buildEscrowSetup,
  buildRelease,
  buildRentPayment,
  parsePrepared,
} from "../src/stellar.js";
import { guardianNextAction } from "../src/agent.js";

// Public keys only. Secrets from these throwaway keypairs are never stored,
// printed, or used to sign anything.
const tenant = Keypair.random().publicKey();
const landlord = Keypair.random().publicKey();
const arbiter = Keypair.random().publicKey();
const escrow = Keypair.random().publicKey();

const leaseEnd = 1_800_000_000;
const disputeEnd = leaseEnd + 14 * 24 * 3600;

function terms(): EscrowTerms {
  return {
    agreementId: "kost-melati-room-12-2027",
    tenantPublicKey: tenant,
    landlordPublicKey: landlord,
    arbiterPublicKey: arbiter,
    escrowPublicKey: escrow,
    depositStroops: xlmToStroops("100"),
    maxDeductionStroops: xlmToStroops("20"),
    leaseEndUnix: leaseEnd,
    disputeWindowEndUnix: disputeEnd,
  };
}

test("xlm and stroops convert exactly", () => {
  assert.equal(xlmToStroops("100"), 1_000_000_000n);
  assert.equal(xlmToStroops("0.0000001"), 1n);
  assert.equal(stroopsToXlm(1_234_567_890n), "123.456789");
  assert.throws(() => xlmToStroops("1.00000001"));
  assert.throws(() => xlmToStroops("-5"));
});

test("escrow creation rejects duplicate keys and bad terms", () => {
  assert.throws(() => createEscrow({ ...terms(), arbiterPublicKey: tenant }));
  assert.throws(() =>
    createEscrow({ ...terms(), maxDeductionStroops: xlmToStroops("101") }),
  );
  assert.throws(() =>
    createEscrow({ ...terms(), disputeWindowEndUnix: leaseEnd }),
  );
});

test("funding must match the agreed deposit exactly", () => {
  const state = createEscrow(terms());
  assert.throws(() => fundEscrow(state, xlmToStroops("99")));
  const funded = fundEscrow(state, xlmToStroops("100"));
  assert.equal(funded.status, "funded");
  assert.throws(() => fundEscrow(funded, xlmToStroops("100")));
});

test("normal release needs tenant and landlord, deduction capped", () => {
  const funded = fundEscrow(createEscrow(terms()), xlmToStroops("100"));
  assert.throws(() =>
    releaseEscrow(funded, {
      approvals: ["tenant"],
      deductionStroops: 0n,
      nowUnix: leaseEnd,
    }),
  );
  assert.throws(() =>
    releaseEscrow(funded, {
      approvals: ["tenant", "arbiter"],
      deductionStroops: 0n,
      nowUnix: leaseEnd,
    }),
  );
  assert.throws(() =>
    releaseEscrow(funded, {
      approvals: ["tenant", "landlord"],
      deductionStroops: xlmToStroops("21"),
      nowUnix: leaseEnd,
    }),
  );
  const released = releaseEscrow(funded, {
    approvals: ["tenant", "landlord"],
    deductionStroops: xlmToStroops("20"),
    nowUnix: leaseEnd,
  });
  assert.equal(released.status, "released");
});

test("dispute path needs arbiter plus one party", () => {
  const funded = fundEscrow(createEscrow(terms()), xlmToStroops("100"));
  assert.throws(() =>
    openDispute(funded, { openedBy: "arbiter", reason: "damage", nowUnix: leaseEnd }),
  );
  const disputed = openDispute(funded, {
    openedBy: "tenant",
    reason: "Wall damage charge above the agreed cap",
    nowUnix: leaseEnd,
  });
  assert.equal(disputed.status, "disputed");
  assert.ok(disputed.disputeReasonHashHex);
  assert.throws(() =>
    resolveDispute(disputed, {
      approvals: ["tenant", "landlord"],
      deductionStroops: 0n,
    }),
  );
  const resolved = resolveDispute(disputed, {
    approvals: ["arbiter", "landlord"],
    deductionStroops: xlmToStroops("10"),
  });
  assert.equal(resolved.status, "released");
});

test("deadline refund only after the dispute window", () => {
  const funded = fundEscrow(createEscrow(terms()), xlmToStroops("100"));
  assert.throws(() => refundAfterDeadline(funded, { nowUnix: disputeEnd }));
  const refunded = refundAfterDeadline(funded, { nowUnix: disputeEnd + 1 });
  assert.equal(refunded.status, "refunded");
});

test("rent history records months in order with on-time flags", () => {
  let state = fundEscrow(createEscrow(terms()), xlmToStroops("100"));
  assert.throws(() =>
    recordRent(state, {
      monthIndex: 2,
      amountStroops: xlmToStroops("50"),
      paidAtUnix: 100,
      dueAtUnix: 200,
    }),
  );
  state = recordRent(state, {
    monthIndex: 1,
    amountStroops: xlmToStroops("50"),
    paidAtUnix: 100,
    dueAtUnix: 200,
  });
  state = recordRent(state, {
    monthIndex: 2,
    amountStroops: xlmToStroops("50"),
    paidAtUnix: 300,
    dueAtUnix: 200,
  });
  assert.deepEqual(rentHistorySummary(state), {
    monthsRecorded: 2,
    monthsOnTime: 1,
    onTimeRatePercent: 50,
  });
  assert.notEqual(
    state.rentRecords[0].memoHashHex,
    state.rentRecords[1].memoHashHex,
  );
});

test("setup transaction installs 2-of-3 multisig and pre-authorized refund", () => {
  const refund = buildDeadlineRefund(terms(), "42");
  const setup = buildEscrowSetup(terms(), "42", refund.hashHex);
  assert.equal(setup.signatures, 0);
  const tx = parsePrepared(setup.xdr);
  assert.equal(tx.source, escrow);
  assert.equal(tx.operations.length, 4);
  const first = tx.operations[0] as unknown as Record<string, unknown>;
  assert.equal(first.masterWeight, 0);
  assert.equal(first.medThreshold, 2);
  assert.equal(first.highThreshold, 2);
  const signerKeys = tx.operations.map((op) => {
    const signer = (op as unknown as { signer?: Record<string, unknown> }).signer;
    return signer?.ed25519PublicKey ?? "preauth";
  });
  assert.deepEqual(signerKeys, [tenant, landlord, arbiter, "preauth"]);
});

test("deadline refund pays tenant in full and opens after the window", () => {
  const refund = buildDeadlineRefund(terms(), "7");
  assert.equal(refund.signatures, 0);
  const tx = parsePrepared(refund.xdr);
  assert.equal(tx.timeBounds?.minTime, String(disputeEnd + 1));
  const op = tx.operations[0] as unknown as Record<string, unknown>;
  assert.equal(op.destination, tenant);
  assert.equal(op.amount, "100.0000000");
});

test("deposit and rent transactions carry agreement memo hashes", () => {
  const deposit = buildDeposit(terms(), "3");
  const rent = buildRentPayment(terms(), "4", 1, xlmToStroops("50"));
  const depositTx = parsePrepared(deposit.xdr);
  const rentTx = parsePrepared(rent.xdr);
  assert.equal(deposit.signatures, 0);
  assert.equal(rent.signatures, 0);
  assert.equal(depositTx.memo.type, "hash");
  assert.equal(rentTx.memo.type, "hash");
  assert.notDeepEqual(depositTx.memo.value, rentTx.memo.value);
});

test("release split is atomic and capped", () => {
  assert.throws(() => buildRelease(terms(), "9", xlmToStroops("21")));
  const release = buildRelease(terms(), "9", xlmToStroops("20"));
  const tx = parsePrepared(release.xdr);
  assert.equal(tx.operations.length, 2);
  const amounts = tx.operations.map(
    (op) => (op as unknown as Record<string, unknown>).amount,
  );
  assert.deepEqual(amounts, ["80.0000000", "20.0000000"]);
  const full = buildRelease(terms(), "9", 0n);
  assert.equal(parsePrepared(full.xdr).operations.length, 1);
});

test("invalid public keys are rejected before building", () => {
  assert.throws(() =>
    buildDeposit({ ...terms(), tenantPublicKey: "not-a-key" }, "1"),
  );
});

test("guardian prepares unsigned actions and never signs", () => {
  const funded = fundEscrow(createEscrow(terms()), xlmToStroops("100"));
  const waiting = guardianNextAction(funded, {
    nowUnix: leaseEnd - 1000,
    escrowSequence: "42",
  });
  assert.equal(waiting.kind, "wait");

  const release = guardianNextAction(funded, {
    nowUnix: leaseEnd,
    escrowSequence: "42",
  });
  assert.equal(release.kind, "prepare-release");
  if (release.kind === "prepare-release") {
    assert.equal(release.transaction.signatures, 0);
  }

  const refund = guardianNextAction(funded, {
    nowUnix: disputeEnd + 1,
    escrowSequence: "42",
  });
  assert.equal(refund.kind, "prepare-deadline-refund");
  if (refund.kind === "prepare-deadline-refund") {
    assert.equal(refund.transaction.signatures, 0);
    assert.equal(refund.transaction.sourceAccount, escrow);
  }
});

import { agreementMemoHash, rentMemoHash } from "../src/escrow.js";

test("release and refund are mutually exclusive in both orders", () => {
  const funded = fundEscrow(createEscrow(terms()), xlmToStroops("100"));
  const released = releaseEscrow(funded, {
    approvals: ["tenant", "landlord"],
    deductionStroops: 0n,
    nowUnix: leaseEnd,
  });
  assert.throws(() => refundAfterDeadline(released, { nowUnix: disputeEnd + 1 }));
  assert.throws(() =>
    recordRent(released, {
      monthIndex: 1,
      amountStroops: 1n,
      paidAtUnix: 1,
      dueAtUnix: 1,
    }),
  );
  const refunded = refundAfterDeadline(funded, { nowUnix: disputeEnd + 1 });
  assert.throws(() =>
    releaseEscrow(refunded, {
      approvals: ["tenant", "landlord"],
      deductionStroops: 0n,
      nowUnix: disputeEnd + 1,
    }),
  );
  const disputed = openDispute(funded, {
    openedBy: "landlord",
    reason: "unpaid utilities",
    nowUnix: leaseEnd,
  });
  const disputedRefunded = refundAfterDeadline(disputed, {
    nowUnix: disputeEnd + 1,
  });
  assert.equal(disputedRefunded.status, "refunded");
  assert.throws(() =>
    resolveDispute(disputedRefunded, {
      approvals: ["arbiter", "tenant"],
      deductionStroops: 0n,
    }),
  );
});

test("deduction cap boundary is exact to one stroop", () => {
  const funded = fundEscrow(createEscrow(terms()), xlmToStroops("100"));
  const atCap = releaseEscrow(funded, {
    approvals: ["tenant", "landlord"],
    deductionStroops: xlmToStroops("20"),
    nowUnix: leaseEnd,
  });
  assert.equal(atCap.status, "released");
  assert.throws(() =>
    releaseEscrow(funded, {
      approvals: ["tenant", "landlord"],
      deductionStroops: xlmToStroops("20") + 1n,
      nowUnix: leaseEnd,
    }),
  );
  assert.throws(() => buildRelease(terms(), "9", xlmToStroops("20") + 1n));
  assert.throws(() => buildRelease(terms(), "9", -1n));
  const disputed = openDispute(funded, {
    openedBy: "tenant",
    reason: "cap check",
    nowUnix: leaseEnd,
  });
  assert.throws(() =>
    resolveDispute(disputed, {
      approvals: ["arbiter", "tenant"],
      deductionStroops: xlmToStroops("20") + 1n,
    }),
  );
});

test("time boundaries are exact for dispute, deduction, and refund", () => {
  const funded = fundEscrow(createEscrow(terms()), xlmToStroops("100"));
  assert.throws(() =>
    releaseEscrow(funded, {
      approvals: ["tenant", "landlord"],
      deductionStroops: 1n,
      nowUnix: leaseEnd - 1,
    }),
  );
  const earlyFull = releaseEscrow(funded, {
    approvals: ["tenant", "landlord"],
    deductionStroops: 0n,
    nowUnix: leaseEnd - 1,
  });
  assert.equal(earlyFull.status, "released");
  const atClose = openDispute(funded, {
    openedBy: "tenant",
    reason: "last second",
    nowUnix: disputeEnd,
  });
  assert.equal(atClose.status, "disputed");
  assert.throws(() =>
    openDispute(funded, {
      openedBy: "tenant",
      reason: "too late",
      nowUnix: disputeEnd + 1,
    }),
  );
  const refundTx = parsePrepared(buildDeadlineRefund(terms(), "11").xdr);
  assert.equal(refundTx.timeBounds?.minTime, String(disputeEnd + 1));
  assert.equal(refundTx.timeBounds?.maxTime, "0");
});

test("memo hashes match the agreement and rent derivations exactly", () => {
  const depositTx = parsePrepared(buildDeposit(terms(), "3").xdr);
  const rentTx = parsePrepared(
    buildRentPayment(terms(), "4", 2, xlmToStroops("50")).xdr,
  );
  assert.deepEqual(
    Buffer.from(depositTx.memo.value as Buffer),
    agreementMemoHash(terms().agreementId),
  );
  assert.deepEqual(
    Buffer.from(rentTx.memo.value as Buffer),
    rentMemoHash(terms().agreementId, 2),
  );
  assert.notDeepEqual(
    agreementMemoHash(terms().agreementId),
    agreementMemoHash("another-agreement"),
  );
  assert.throws(() => agreementMemoHash("  "));
  assert.throws(() => rentMemoHash(terms().agreementId, 0));
});

test("multisig thresholds and signer weights are all pinned", () => {
  const refund = buildDeadlineRefund(terms(), "42");
  const setupTx = parsePrepared(buildEscrowSetup(terms(), "42", refund.hashHex).xdr);
  const ops = setupTx.operations as unknown as Array<Record<string, any>>;
  assert.equal(ops[0].masterWeight, 0);
  assert.equal(ops[0].lowThreshold, 2);
  assert.equal(ops[0].medThreshold, 2);
  assert.equal(ops[0].highThreshold, 2);
  assert.deepEqual(
    ops.map((op) => op.signer.weight),
    [1, 1, 1, 2],
  );
  assert.equal(
    Buffer.from(ops[3].signer.preAuthTx).toString("hex"),
    refund.hashHex,
  );
  assert.throws(() => buildEscrowSetup(terms(), "42", "abcd"));
});

test("release and refund compete for the same escrow sequence", () => {
  const refund = buildDeadlineRefund(terms(), "42");
  const release = buildRelease(terms(), "42", 0n);
  assert.equal(refund.sequence, "43");
  assert.equal(release.sequence, refund.sequence);
  assert.equal(refund.sourceAccount, escrow);
  assert.equal(release.sourceAccount, escrow);
  assert.notEqual(refund.hashHex, release.hashHex);
  assert.equal(refund.signatures, 0);
  assert.equal(release.signatures, 0);
});

test("guardian refuses terminal and unfunded states", () => {
  const created = createEscrow(terms());
  assert.equal(
    guardianNextAction(created, { nowUnix: disputeEnd + 1, escrowSequence: "1" }).kind,
    "wait",
  );
  const funded = fundEscrow(created, xlmToStroops("100"));
  const released = releaseEscrow(funded, {
    approvals: ["tenant", "landlord"],
    deductionStroops: 0n,
    nowUnix: leaseEnd,
  });
  assert.equal(
    guardianNextAction(released, { nowUnix: disputeEnd + 1, escrowSequence: "2" }).kind,
    "wait",
  );
  const refunded = refundAfterDeadline(funded, { nowUnix: disputeEnd + 1 });
  assert.equal(
    guardianNextAction(refunded, { nowUnix: disputeEnd + 2, escrowSequence: "3" }).kind,
    "wait",
  );
  const disputed = openDispute(funded, {
    openedBy: "tenant",
    reason: "guardian check",
    nowUnix: leaseEnd - 10,
  });
  const disputeAction = guardianNextAction(disputed, {
    nowUnix: leaseEnd - 10,
    escrowSequence: "4",
    deductionStroops: xlmToStroops("5"),
  });
  assert.equal(disputeAction.kind, "prepare-release");
  if (disputeAction.kind === "prepare-release") {
    assert.equal(disputeAction.transaction.signatures, 0);
  }
  assert.throws(() =>
    guardianNextAction(disputed, {
      nowUnix: leaseEnd,
      escrowSequence: "4",
      deductionStroops: xlmToStroops("21"),
    }),
  );
});

test("amount and rent timing boundaries are exact", () => {
  assert.equal(stroopsToXlm(1n), "0.0000001");
  assert.equal(stroopsToXlm(0n), "0");
  assert.throws(() => xlmToStroops("0"));
  assert.throws(() => xlmToStroops(""));
  assert.throws(() => stroopsToXlm(-1n));
  let state = fundEscrow(createEscrow(terms()), xlmToStroops("100"));
  state = recordRent(state, {
    monthIndex: 1,
    amountStroops: xlmToStroops("50"),
    paidAtUnix: 200,
    dueAtUnix: 200,
  });
  assert.equal(state.rentRecords[0].onTime, true);
  assert.throws(() =>
    recordRent(state, {
      monthIndex: 2,
      amountStroops: 0n,
      paidAtUnix: 200,
      dueAtUnix: 200,
    }),
  );
});

test("transaction builders reject duplicate keys and a cap above the deposit", () => {
  assert.throws(() =>
    buildDeposit({ ...terms(), arbiterPublicKey: tenant }, "1"),
  );
  assert.throws(() =>
    buildRelease(
      { ...terms(), maxDeductionStroops: xlmToStroops("101") },
      "1",
      0n,
    ),
  );
  assert.throws(() =>
    buildDeadlineRefund({ ...terms(), escrowPublicKey: tenant }, "1"),
  );
});

test("agreement IDs are bounded before hashing", () => {
  assert.throws(() =>
    buildDeposit({ ...terms(), agreementId: "x".repeat(129) }, "1"),
  );
  assert.equal(
    buildDeposit({ ...terms(), agreementId: "x".repeat(128) }, "1").signatures,
    0,
  );
});
