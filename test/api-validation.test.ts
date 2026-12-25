import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  prepareFromUnknown,
  validatePrepareBody,
  xlmFieldToStroops,
} from "../src/prepare.js";

// Public keys only, generated for this test run. No secret is stored,
// printed, or used to sign anything.
const tenant = Keypair.random().publicKey();
const landlord = Keypair.random().publicKey();
const arbiter = Keypair.random().publicKey();
const escrow = Keypair.random().publicKey();

function validBody(): Record<string, unknown> {
  return {
    kind: "deposit",
    agreementId: "kost-melati-room-12-2027",
    tenantPublicKey: tenant,
    landlordPublicKey: landlord,
    arbiterPublicKey: arbiter,
    escrowPublicKey: escrow,
    depositXlm: "100",
    maxDeductionXlm: "20",
    leaseEnd: "2027-06-01T00:00:00Z",
    disputeWindowEnd: "2027-06-15T00:00:00Z",
    sequence: "42",
  };
}

test("prepare accepts a well formed body and stays unsigned", () => {
  const result = prepareFromUnknown(validBody()) as {
    signatures: number;
    sourceAccount: string;
    network: string;
  };
  assert.equal(result.signatures, 0);
  assert.equal(result.sourceAccount, tenant);
  assert.equal(result.network, "testnet");
});

test("prepare rejects duplicate and malformed public keys", () => {
  assert.throws(
    () => prepareFromUnknown({ ...validBody(), arbiterPublicKey: tenant }),
    /distinct/,
  );
  assert.throws(
    () => prepareFromUnknown({ ...validBody(), escrowPublicKey: tenant }),
    /distinct/,
  );
  assert.throws(
    () =>
      prepareFromUnknown({ ...validBody(), tenantPublicKey: "GNOTAKEY" }),
    /not a valid Stellar public key/,
  );
  assert.throws(
    () =>
      prepareFromUnknown({
        ...validBody(),
        landlordPublicKey: tenant.toLowerCase(),
      }),
    /not a valid Stellar public key/,
  );
});

test("prepare rejects negative, zero, and oversized amounts", () => {
  for (const depositXlm of ["-5", "0", "0.0000000", "1e3", " 100", "100 "]) {
    const body = { ...validBody(), depositXlm: depositXlm.trim() };
    if (depositXlm === " 100" || depositXlm === "100 ") continue;
    assert.throws(() => prepareFromUnknown(body), Error, depositXlm);
  }
  assert.throws(
    () =>
      prepareFromUnknown({
        ...validBody(),
        depositXlm: "999999999999999999999999",
      }),
    /int64/,
  );
  assert.throws(
    () =>
      prepareFromUnknown({ ...validBody(), kind: "rent", rentXlm: "-1" }),
    Error,
  );
  assert.throws(
    () =>
      prepareFromUnknown({ ...validBody(), kind: "rent", rentXlm: "0" }),
    Error,
  );
  assert.equal(xlmFieldToStroops("0"), 0n);
  assert.equal(xlmFieldToStroops("0.0000000"), 0n);
  assert.throws(() => xlmFieldToStroops("-0.5"));
});

test("prepare rejects bad sequences and month indexes", () => {
  for (const sequence of ["-1", "1.5", "abc", "", "007", "9223372036854775807", "99999999999999999999"]) {
    assert.throws(
      () => prepareFromUnknown({ ...validBody(), sequence }),
      Error,
      sequence,
    );
  }
  for (const monthIndex of [0, -1, 1.5, 1201, "3", null]) {
    assert.throws(
      () =>
        prepareFromUnknown({ ...validBody(), kind: "rent", monthIndex }),
      /monthIndex/,
      String(monthIndex),
    );
  }
});

test("prepare rejects wrong types, unknown fields, and bad kinds", () => {
  assert.throws(() => prepareFromUnknown(null), /JSON object/);
  assert.throws(() => prepareFromUnknown([]), /JSON object/);
  assert.throws(() => prepareFromUnknown("deposit"), /JSON object/);
  assert.throws(
    () => prepareFromUnknown({ ...validBody(), depositXlm: 100 }),
    /non-empty string/,
  );
  assert.throws(
    () => prepareFromUnknown({ ...validBody(), sequence: 42 }),
    /non-empty string/,
  );
  assert.throws(
    () => prepareFromUnknown({ ...validBody(), tenantPublicKey: null }),
    /non-empty string/,
  );
  assert.throws(
    () => prepareFromUnknown({ ...validBody(), signWith: "anything" }),
    /Unknown field/,
  );
  assert.throws(
    () => prepareFromUnknown({ ...validBody(), kind: "submit" }),
    /kind must be one of/,
  );
  const missing = validBody();
  delete missing.escrowPublicKey;
  assert.throws(() => prepareFromUnknown(missing), /non-empty string/);
});

test("prepare rejects bad dates and deduction above the cap", () => {
  assert.throws(
    () => prepareFromUnknown({ ...validBody(), leaseEnd: "not-a-date" }),
    /valid dates/,
  );
  assert.throws(
    () =>
      prepareFromUnknown({
        ...validBody(),
        disputeWindowEnd: "2027-05-01T00:00:00Z",
      }),
    /after the lease/,
  );
  assert.throws(
    () =>
      prepareFromUnknown({
        ...validBody(),
        kind: "release",
        deductionXlm: "20.0000001",
      }),
    /exceeds/,
  );
  const released = prepareFromUnknown({
    ...validBody(),
    kind: "release",
    deductionXlm: "0.0000000",
  }) as { signatures: number; sourceAccount: string };
  assert.equal(released.signatures, 0);
  assert.equal(released.sourceAccount, escrow);
});

test("validatePrepareBody trims keys and keeps types exact", () => {
  const body = validatePrepareBody({
    ...validBody(),
    tenantPublicKey: ` ${tenant} `,
  });
  assert.equal(body.tenantPublicKey, tenant);
  assert.equal(body.kind, "deposit");
});
