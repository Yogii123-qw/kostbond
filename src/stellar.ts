import {
  Account,
  Asset,
  Memo,
  Networks,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import {
  agreementMemoHash,
  createEscrow,
  rentMemoHash,
  stroopsToXlm,
  type EscrowTerms,
} from "./escrow.js";
import {
  verifyEvidenceTimeline,
  type EvidenceTimeline,
} from "./evidence.js";

export const EVIDENCE_ANCHOR_DATA_NAME = "kostbond:evidence-head";

export const TESTNET_PASSPHRASE = Networks.TESTNET;
export const HORIZON_TESTNET_URL = "https://horizon-testnet.stellar.org";
export const FRIENDBOT_URL = "https://friendbot.stellar.org";
const BASE_FEE = "100";

export interface PreparedTransaction {
  kind: string;
  xdr: string;
  hashHex: string;
  sourceAccount: string;
  sequence: string;
  signatures: number;
  network: "testnet";
}

function requirePublicKey(label: string, key: string): void {
  if (!StrKey.isValidEd25519PublicKey(key)) {
    throw new Error(`${label} is not a valid Stellar public key`);
  }
}

function validateTerms(terms: EscrowTerms): void {
  createEscrow(terms);
  requirePublicKey("tenantPublicKey", terms.tenantPublicKey);
  requirePublicKey("landlordPublicKey", terms.landlordPublicKey);
  requirePublicKey("arbiterPublicKey", terms.arbiterPublicKey);
  requirePublicKey("escrowPublicKey", terms.escrowPublicKey);
}

function finish(kind: string, tx: Transaction): PreparedTransaction {
  return {
    kind,
    xdr: tx.toXDR(),
    hashHex: Buffer.from(tx.hash()).toString("hex"),
    sourceAccount: tx.source,
    sequence: tx.sequence,
    signatures: tx.signatures.length,
    network: "testnet",
  };
}

function builder(source: string, sequence: string): TransactionBuilder {
  return new TransactionBuilder(new Account(source, sequence), {
    fee: BASE_FEE,
    networkPassphrase: TESTNET_PASSPHRASE,
  });
}

/**
 * Builds the deadline refund first so its hash can be registered as a
 * pre-authorized signer during escrow setup. The refund cannot be submitted
 * before disputeWindowEndUnix because of its timebounds, and it consumes the
 * escrow sequence, so a release and a refund can never both land.
 */
export function buildDeadlineRefund(
  terms: EscrowTerms,
  escrowSequence: string,
): PreparedTransaction {
  validateTerms(terms);
  const tx = builder(terms.escrowPublicKey, escrowSequence)
    .addOperation(
      Operation.payment({
        destination: terms.tenantPublicKey,
        asset: Asset.native(),
        amount: stroopsToXlm(terms.depositStroops),
      }),
    )
    .addMemo(Memo.hash(agreementMemoHash(terms.agreementId)))
    .setTimebounds(terms.disputeWindowEndUnix + 1, 0)
    .build();
  return finish("deadline-refund", tx);
}

/**
 * Escrow setup: the escrow account master key weight is set to 0 and the
 * tenant, landlord, and arbiter become weight-1 signers with medium and high
 * thresholds of 2. The pre-authorized refund hash is added with weight 2 so
 * the deadline refund can land without any party signature after its
 * timebounds open. Nobody, including the guardian agent, holds a key that can
 * move the deposit alone.
 */
export function buildEscrowSetup(
  terms: EscrowTerms,
  escrowSequence: string,
  deadlineRefundHashHex: string,
): PreparedTransaction {
  validateTerms(terms);
  const refundHash = Buffer.from(deadlineRefundHashHex, "hex");
  if (refundHash.length !== 32) {
    throw new Error("deadlineRefundHashHex must be a 32 byte hash");
  }
  const tx = builder(terms.escrowPublicKey, escrowSequence)
    .addOperation(
      Operation.setOptions({
        masterWeight: 0,
        lowThreshold: 2,
        medThreshold: 2,
        highThreshold: 2,
        signer: { ed25519PublicKey: terms.tenantPublicKey, weight: 1 },
      }),
    )
    .addOperation(
      Operation.setOptions({
        signer: { ed25519PublicKey: terms.landlordPublicKey, weight: 1 },
      }),
    )
    .addOperation(
      Operation.setOptions({
        signer: { ed25519PublicKey: terms.arbiterPublicKey, weight: 1 },
      }),
    )
    .addOperation(
      Operation.setOptions({
        signer: { preAuthTx: refundHash, weight: 2 },
      }),
    )
    .addMemo(Memo.hash(agreementMemoHash(terms.agreementId)))
    .setTimeout(0)
    .build();
  return finish("escrow-setup", tx);
}

export function buildDeposit(
  terms: EscrowTerms,
  tenantSequence: string,
): PreparedTransaction {
  validateTerms(terms);
  const tx = builder(terms.tenantPublicKey, tenantSequence)
    .addOperation(
      Operation.payment({
        destination: terms.escrowPublicKey,
        asset: Asset.native(),
        amount: stroopsToXlm(terms.depositStroops),
      }),
    )
    .addMemo(Memo.hash(agreementMemoHash(terms.agreementId)))
    .setTimeout(0)
    .build();
  return finish("deposit", tx);
}

export function buildRentPayment(
  terms: EscrowTerms,
  tenantSequence: string,
  monthIndex: number,
  amountStroops: bigint,
): PreparedTransaction {
  validateTerms(terms);
  if (amountStroops <= 0n) throw new Error("Rent amount must be positive");
  const tx = builder(terms.tenantPublicKey, tenantSequence)
    .addOperation(
      Operation.payment({
        destination: terms.landlordPublicKey,
        asset: Asset.native(),
        amount: stroopsToXlm(amountStroops),
      }),
    )
    .addMemo(Memo.hash(rentMemoHash(terms.agreementId, monthIndex)))
    .setTimeout(0)
    .build();
  return finish("rent-payment", tx);
}

/**
 * Normal or dispute release. The deduction, when present, is paid to the
 * landlord in the same transaction as the tenant refund, so the split is
 * atomic and visible in one transaction hash.
 */
export function buildRelease(
  terms: EscrowTerms,
  escrowSequence: string,
  deductionStroops: bigint,
): PreparedTransaction {
  validateTerms(terms);
  if (
    deductionStroops < 0n ||
    deductionStroops > terms.maxDeductionStroops ||
    deductionStroops > terms.depositStroops
  ) {
    throw new Error("Deduction exceeds the maximum agreed before funding");
  }
  const refundStroops = terms.depositStroops - deductionStroops;
  const b = builder(terms.escrowPublicKey, escrowSequence);
  if (refundStroops > 0n) {
    b.addOperation(
      Operation.payment({
        destination: terms.tenantPublicKey,
        asset: Asset.native(),
        amount: stroopsToXlm(refundStroops),
      }),
    );
  }
  if (deductionStroops > 0n) {
    b.addOperation(
      Operation.payment({
        destination: terms.landlordPublicKey,
        asset: Asset.native(),
        amount: stroopsToXlm(deductionStroops),
      }),
    );
  }
  const tx = b
    .addMemo(Memo.hash(agreementMemoHash(terms.agreementId)))
    .setTimeout(0)
    .build();
  return finish("release", tx);
}

/**
 * Prepares the on-chain anchor for the evidence timeline head hash. The
 * source is one party account, never the escrow account, so anchoring does
 * not consume the escrow sequence that release and deadline refund race on.
 * The manageData value carries the 32 byte head hash and the memo hash binds
 * the transaction to the agreement. Prepared unsigned like every KostBond
 * transaction. The timeline is anchored only after a party signs and the
 * transaction lands. This builder alone proves nothing on-chain.
 */
export function buildEvidenceAnchor(
  terms: EscrowTerms,
  timeline: EvidenceTimeline,
  anchorPublicKey: string,
  anchorSequence: string,
): PreparedTransaction {
  validateTerms(terms);
  requirePublicKey("anchorPublicKey", anchorPublicKey);
  const parties = [
    terms.tenantPublicKey,
    terms.landlordPublicKey,
    terms.arbiterPublicKey,
  ];
  if (!parties.includes(anchorPublicKey)) {
    throw new Error("Anchor source must be the tenant, landlord, or arbiter");
  }
  const check = verifyEvidenceTimeline(timeline, terms.agreementId);
  if (!check.ok) {
    throw new Error(
      `Refusing to anchor a broken timeline at seq ${check.atSeq}: ${check.reason}`,
    );
  }
  if (!check.headHashHex) {
    throw new Error("Refusing to anchor an empty evidence timeline");
  }
  const tx = builder(anchorPublicKey, anchorSequence)
    .addOperation(
      Operation.manageData({
        name: EVIDENCE_ANCHOR_DATA_NAME,
        value: Buffer.from(check.headHashHex, "hex"),
      }),
    )
    .addMemo(Memo.hash(agreementMemoHash(terms.agreementId)))
    .setTimeout(0)
    .build();
  return finish("evidence-anchor", tx);
}

export type EvidenceAnchorCheck =
  | { ok: true; headHashHex: string; sourceAccount: string }
  | { ok: false; reason: string };

/**
 * Checks a prepared or landed anchor transaction against a timeline. A
 * judge can run this on the XDR from Horizon after the testnet run and
 * confirm the anchored head is the head of the exported timeline.
 */
export function verifyEvidenceAnchor(
  xdr: string,
  terms: EscrowTerms,
  timeline: EvidenceTimeline,
): EvidenceAnchorCheck {
  const check = verifyEvidenceTimeline(timeline, terms.agreementId);
  if (!check.ok || !check.headHashHex) {
    return { ok: false, reason: "Timeline does not verify" };
  }
  let tx: Transaction;
  try {
    tx = parsePrepared(xdr);
  } catch {
    return { ok: false, reason: "Anchor XDR does not parse on testnet" };
  }
  const parties = [
    terms.tenantPublicKey,
    terms.landlordPublicKey,
    terms.arbiterPublicKey,
  ];
  if (!parties.includes(tx.source)) {
    return { ok: false, reason: "Anchor source is not a party" };
  }
  if (tx.operations.length !== 1) {
    return { ok: false, reason: "Anchor must carry exactly one operation" };
  }
  const op = tx.operations[0];
  if (op.type !== "manageData" || op.name !== EVIDENCE_ANCHOR_DATA_NAME) {
    return { ok: false, reason: "Anchor operation is not the evidence data entry" };
  }
  const valueHex = op.value ? Buffer.from(op.value).toString("hex") : "";
  if (valueHex !== check.headHashHex) {
    return { ok: false, reason: "Anchored value is not the timeline head" };
  }
  const memo = tx.memo;
  const memoHex =
    memo.type === "hash" && memo.value
      ? Buffer.from(memo.value as Buffer).toString("hex")
      : "";
  if (memoHex !== agreementMemoHash(terms.agreementId).toString("hex")) {
    return { ok: false, reason: "Anchor memo is not the agreement hash" };
  }
  return { ok: true, headHashHex: check.headHashHex, sourceAccount: tx.source };
}

export function parsePrepared(xdr: string): Transaction {
  const tx = TransactionBuilder.fromXDR(xdr, TESTNET_PASSPHRASE);
  if (!(tx instanceof Transaction)) {
    throw new Error("Expected a plain transaction, not a fee bump transaction");
  }
  return tx;
}

export function explorerTxUrl(hashHex: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${hashHex}`;
}
