import { Keypair } from "@stellar/stellar-sdk";
import {
  addDisputeEvidence,
  createEscrow,
  fundEscrow,
  openDispute,
  recordRent,
  resolveDispute,
  xlmToStroops,
} from "./escrow.js";
import { verifyEvidenceTimeline } from "./evidence.js";
import { buildRentProof, verifyRentProof } from "./rent-proof.js";
import {
  buildDeadlineRefund,
  buildDeposit,
  buildEscrowSetup,
  buildEvidenceAnchor,
  buildRelease,
  buildRentPayment,
  verifyEvidenceAnchor,
} from "./stellar.js";
import { guardianNextAction, guardianWarnings } from "./agent.js";

// Judge walkthrough. Public keys only: the secret halves of these throwaway
// keypairs are never stored, printed, or used. Every transaction below is
// prepared unsigned. Nothing is signed or submitted.
const tenant = Keypair.random().publicKey();
const landlord = Keypair.random().publicKey();
const arbiter = Keypair.random().publicKey();
const escrow = Keypair.random().publicKey();

const leaseEnd = 1_800_000_000;
const disputeEnd = leaseEnd + 14 * 24 * 3600;
const terms = {
  agreementId: "judge-walkthrough-room-1",
  tenantPublicKey: tenant,
  landlordPublicKey: landlord,
  arbiterPublicKey: arbiter,
  escrowPublicKey: escrow,
  depositStroops: xlmToStroops("100"),
  maxDeductionStroops: xlmToStroops("20"),
  leaseEndUnix: leaseEnd,
  disputeWindowEndUnix: disputeEnd,
};

const refund = buildDeadlineRefund(terms, "42");
const prepared = [
  refund,
  buildEscrowSetup(terms, "42", refund.hashHex),
  buildDeposit(terms, "7"),
  buildRentPayment(terms, "8", 1, xlmToStroops("50")),
  buildRelease(terms, "42", xlmToStroops("5")),
];

for (const tx of prepared) {
  console.log(
    `${tx.kind} source=${tx.sourceAccount} sequence=${tx.sequence} signatures=${tx.signatures} hash=${tx.hashHex}`,
  );
}

const funded = fundEscrow(createEscrow(terms), xlmToStroops("100"));
let paid = funded;
for (const month of [1, 2, 3]) {
  paid = recordRent(paid, {
    monthIndex: month,
    amountStroops: xlmToStroops("50"),
    paidAtUnix: leaseEnd - (4 - month) * 30 * 24 * 3600,
    dueAtUnix: leaseEnd - (4 - month) * 30 * 24 * 3600 + 3600,
  });
}
const proof = buildRentProof(paid);
const proofCheck = verifyRentProof(proof, paid.evidenceTimeline);
console.log(
  `rent proof months=${proof.monthsRecorded} onTime=${proof.monthsOnTime} rate=${proof.onTimeRatePercent} verify=${proofCheck.ok} proofHash=${proof.proofHashHex}`,
);
const action = guardianNextAction(paid, {
  nowUnix: leaseEnd,
  escrowSequence: "42",
});
console.log(`guardian at lease end: ${action.kind}. ${action.reason}`);
const warnings = guardianWarnings(paid, {
  nowUnix: leaseEnd - 2 * 24 * 3600,
  nextRentDueUnix: leaseEnd - 24 * 3600,
  anchorLanded: false,
});
console.log(
  `guardian warnings=${warnings.length} kinds=${warnings.map((w) => w.kind).join(",")} delivery=none-list-only`,
);
let disputed = openDispute(paid, {
  openedBy: "landlord",
  reason: "Wall damage beyond normal wear",
  nowUnix: leaseEnd + 3600,
});
disputed = addDisputeEvidence(disputed, {
  actor: "landlord",
  evidenceText: "Move-out photo set recorded by landlord",
  atUnix: leaseEnd + 7200,
});
disputed = addDisputeEvidence(disputed, {
  actor: "tenant",
  evidenceText: "Move-in photo set recorded by tenant",
  atUnix: leaseEnd + 7300,
});
const resolved = resolveDispute(disputed, {
  approvals: ["arbiter", "tenant"],
  deductionStroops: xlmToStroops("5"),
  nowUnix: leaseEnd + 8000,
});
const chain = verifyEvidenceTimeline(resolved.evidenceTimeline, terms.agreementId);
const tampered = resolved.evidenceTimeline.map((entry, index) =>
  index === 2 ? { ...entry, atUnix: entry.atUnix + 1 } : entry,
);
console.log(
  `evidence timeline entries=${resolved.evidenceTimeline.length} verify=${chain.ok} head=${chain.ok ? chain.headHashHex : "none"}`,
);
console.log(
  `evidence tamper check rejected=${!verifyEvidenceTimeline(tampered).ok}`,
);
const anchor = buildEvidenceAnchor(
  terms,
  resolved.evidenceTimeline,
  arbiter,
  "11",
);
const anchorCheck = verifyEvidenceAnchor(
  anchor.xdr,
  terms,
  resolved.evidenceTimeline,
);
console.log(
  `evidence anchor kind=${anchor.kind} source=arbiter signatures=${anchor.signatures} verify=${anchorCheck.ok} hash=${anchor.hashHex}`,
);
console.log(
  "All transactions above are unsigned testnet preparations. No transaction was signed or submitted.",
);
