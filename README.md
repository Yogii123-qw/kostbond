# KostBond

Rental deposit escrow on Stellar testnet for boarding houses in Indonesia.

A tenant deposit is locked in a Stellar account controlled by a 2-of-3 multisig: tenant, landlord, and a neutral arbiter each hold one signing key with weight 1, and the account thresholds are 2. The escrow account master key weight is set to 0 during setup, so no single party can move the deposit alone.

## Why this exists

Boarding house deposits in Indonesia are usually paid in cash or by transfer to a personal account. The return terms are rarely written down, damage deductions can be one-sided, and a tenant who always paid rent on time has no portable proof when moving to the next boarding house.

KostBond fixes the terms before funds move: deposit amount, maximum deduction, lease end date, and dispute window end date. Every transaction carries a memo hash of the agreement ID, and every monthly rent payment carries a memo hash of the agreement ID and month number. The result is a rent history that a future landlord can verify on the ledger without seeing the tenant name or full address.

## How it works

1. The deadline refund transaction is built first. It pays the full deposit back to the tenant and its timebounds open only after the dispute window ends.
2. Escrow setup registers the tenant, landlord, and arbiter as weight-1 signers, sets thresholds to 2, sets the master key weight to 0, and registers the deadline refund hash as a pre-authorized signer with weight 2.
3. The tenant pays the deposit into the escrow account.
4. Monthly rent payments go from tenant to landlord with rent memo hashes.
5. Normal release needs tenant and landlord signatures. A deduction, capped at the amount agreed before funding, is paid to the landlord in the same transaction as the tenant refund.
6. A dispute needs the arbiter plus one party. The dispute reason is stored as a hash, not as public text.
7. If the dispute window ends without a release, anyone can submit the pre-authorized refund. It consumes the escrow sequence, so a release and a refund can never both land.

The guardian agent watches deadlines and prepares unsigned release or refund transactions for humans to sign in their own wallets. It holds no secret keys. It cannot sign, submit, or move funds. `guardianWarnings` also computes a deterministic deadline warning list from escrow state and terms: deposit not funded, rent due or overdue, lease end near, dispute window closing, refund claimable, and evidence anchor not landed, sorted by due time. The list is local output only. It sends no notification, and a caller that delivers warnings must prove delivery through its own channel.

Every state change also appends one entry to a hash-linked evidence timeline: terms fixed, deposit funded, rent recorded, dispute opened, dispute evidence, dispute resolved, released, or deadline refunded. Evidence text never enters the record. Only its SHA-256 hash does, chained to the previous entry hash and bound to the agreement ID at genesis. Editing a payload, reordering entries, duplicating a sequence number, or backdating an entry breaks verification. The chain proves order and detects later edits. It does not prove that a caller supplied clock time was true.

Any party can anchor the timeline head hash on-chain. `buildEvidenceAnchor` prepares one unsigned manageData transaction from a party account, never the escrow account, so anchoring does not consume the escrow sequence that release and deadline refund race on. The data value is the 32 byte head hash under the name `kostbond:evidence-head`, and the memo hash binds the transaction to the agreement. `verifyEvidenceAnchor` checks an anchor XDR against an exported timeline, so a judge can confirm the anchored head after the testnet run. The timeline counts as anchored only after a party signs and that transaction lands. The anchor landed on Stellar testnet on 25 Dec 2026. See `docs/TESTNET-PROOF.md`.

A tenant leaving one kost can carry a portable rent proof to the next landlord. `buildRentProof` exports each recorded month with its amount, paid time, on-time flag, rent memo hash, and the evidence timeline entry that recorded it, bound to the agreement ID, tenant public key, and timeline head hash. `verifyRentProof` recomputes the memo hashes, month order, on-time rate, and proof hash, and checks the proof against its timeline when one is supplied. Skipped, duplicated, or reordered months, a memo hash from another agreement, and a tampered amount or rate all fail. The proof carries hashes and public keys only. It carries no signature and does not prove a payment landed on-chain. It proves the records are consistent and bound to this agreement. On-chain proof joins once rent transactions land.

## Demo video and testnet proof

Demo video, 105 seconds: https://github.com/Yogii123-qw/kostbond/blob/main/docs/demo/kostbond-demo-105s.mp4

Six Stellar testnet transactions landed on 25 Dec 2026. Release: https://stellar.expert/explorer/testnet/tx/ad13e27c2fb1e994d22ad40de3e75999db82fb19a50a08a6810dea15ed86ce42

Full hashes and explorer links: `docs/TESTNET-PROOF.md`.

## Judge quick check, about two minutes

Requirements: Node.js 20 or newer. No wallet, no secret key, and no network
account are needed for this check.

```bash
npm install && npm test && npm run demo
```

Expected result: 71 tests pass and 0 fail. The demo then prints five prepared
testnet transactions, deadline refund, escrow setup, deposit, rent payment,
and release, each with `signatures=0`, followed by the guardian lease-end
action and its deterministic warning list, a portable rent proof for three on-time months verifying against its
timeline, an evidence timeline check with nine entries verifying and a tampered
copy rejected, and an unsigned evidence anchor preparation that verifies
against the timeline head. Nothing is signed or submitted.

## Run it locally

Requirements: Node.js 20 or newer.

```bash
npm install
npm test
npm start
```

Wait for the listening line in the terminal, because the start command builds
the TypeScript sources first, then open `http://localhost:4173`. Set `PORT`
to use a different port.

The web page accepts public keys only and prepares unsigned transactions through `POST /api/prepare`. Prepared output includes the transaction XDR, its hash, the source account, the sequence, and the signature count, which is always zero. Signing happens in each party wallet. This server has no signing code and no submission endpoint.

To prepare a transaction against a real testnet account, read the current sequence for the source account from Horizon testnet at `https://horizon-testnet.stellar.org/accounts/<public-key>` and enter it in the form. Testnet accounts can be funded with Friendbot at `https://friendbot.stellar.org`. Testnet XLM has no monetary value.

## Project layout

- `src/escrow.ts` contains the escrow state machine and term validation. Illegal transitions, deductions above the agreed cap, and early deadline refunds are rejected.
- `src/stellar.ts` builds unsigned Stellar testnet transactions: escrow setup with 2-of-3 multisig and pre-authorized refund, deposit, rent payment, release split, and deadline refund.
- `src/agent.ts` contains the keyless guardian logic that decides which unsigned transaction to prepare next and computes the deterministic deadline warning list.
- `test/guardian-warnings.test.ts` pins warning boundaries, terminal-state silence, deterministic order, and invalid input rejection.
- `src/evidence.ts` contains the hash-linked evidence timeline: append rules per actor, full chain verification, and hash-only export.
- `test/evidence.test.ts` pins tamper, reorder, duplicate, backdating, wrong agreement, and actor rule rejection.
- `src/rent-proof.ts` builds and verifies the portable rent proof a tenant carries to the next landlord.
- `test/rent-proof.test.ts` pins tamper, skipped, duplicated, and reordered month rejection.
- `src/server.ts` serves the web page and the preparation API.
- `public/` contains the web interface.
- `test/kostbond.test.ts` contains the mechanical test suite.
- `test/property.test.ts` contains seeded property tests: stroop conservation, cap rejection, terminal-state absorption, and rent history rates.
- `docs/architecture.html` is a self-contained architecture diagram with exact labels.
- `docs/JUDGE-FAQ.md` answers judge questions by rubric and lists troubleshooting steps tested locally, including install, port conflict, Node version, and API 400, 413, and 415 responses.
- `screenshots/` holds the web page at phone and desktop sizes in light and dark themes.
- `src/demo.ts` is the one-command judge walkthrough that prepares unsigned transactions.
- `src/licenses.ts` and `src/license-cli.ts` audit dependency license metadata. Run `npm run audit:licenses` after install. The gate allows permissive licenses and rejects copyleft or unknown metadata. It checks metadata only and is not legal advice.

## Tests

```bash
npm test
```

The suite covers exact XLM and stroop conversion, term validation, funding amount enforcement, release approval rules, deduction caps, the dispute path, deadline refund timing, rent history ordering, multisig setup operations, pre-authorized refund timebounds, memo hashes, atomic release splits, invalid public key rejection, and guardian behavior. Every prepared transaction is asserted to carry zero signatures.

## Current status

Local build with 71 mechanical tests passing and 0 failing, including seeded property and fuzz tests. A throwaway Stellar testnet run landed on 25 Dec 2026: escrow creation, 2-of-3 multisig setup with pre-authorized refund, 100 XLM deposit, 50 XLM rent month 1, evidence anchor from the arbiter account, and a two-signature release split of 95 XLM to the tenant and 5 XLM to the landlord. Hashes, ledgers, public keys, and explorer links are in `docs/TESTNET-PROOF.md`. Testnet only, no mainnet funds.

## Security notes

- Never enter a secret key into the web page. It asks for public keys only.
- Verify destination, amount, memo, and timebounds in your wallet before signing any prepared transaction.
- The arbiter is a trust choice made by tenant and landlord before funding. KostBond makes that choice explicit and limits the arbiter to acting with one of the parties.
- This is testnet software for evaluation. It has not been audited for mainnet use with real funds.

## License

MIT. See `LICENSE`. Dependency license metadata is audited with
`npm run audit:licenses`, which reads the installed tree and fails on
copyleft or unknown licenses.

## Judge walkthrough in one command

```bash
npm install && npm test && npm run demo
```

The test command builds the TypeScript sources and runs the mechanical suite.
The demo command prepares five unsigned testnet transactions with throwaway
public keys, prints each kind, source account, sequence, signature count, and
hash, then asks the guardian for its lease-end action. Signature count is zero
on every line. Nothing is signed or submitted.

## How the evidence maps to the judging rubric

Working product, 30 points: `src/escrow.ts` rejects illegal transitions,
deductions above the pre-agreed cap down to one stroop, early deadline
refunds, and out-of-order rent months. `src/stellar.ts` builds the multisig
setup, deposit, rent, atomic release split, and pre-authorized deadline
refund as unsigned XDR. The release and refund transactions compete for the
same escrow sequence, so both can never land. Run `npm test` and
`npm run demo` to see this without any wallet.

Innovation, 25 points: the deposit terms, deduction cap, dispute window, and
refund path are fixed before funding. A pre-authorized refund with timebounds
gives the tenant a deadline exit that needs no party signature, while the
2-of-3 multisig keeps every other path under tenant, landlord, and arbiter
control. The guardian agent prepares transactions but holds no keys. On top
of that, every state change appends to a hash-linked evidence timeline, so a
dispute carries a tamper-evident order of terms, funding, rent, claims, and
resolution with hashes only and no public evidence text.

Market fit, 25 points: boarding house deposits in Indonesia are commonly
paid to a personal account with unwritten return terms. KostBond makes the
terms explicit, caps deductions before funding, and turns monthly rent memo
hashes into a portable payment history that reveals no tenant name or full
address. Statistics Indonesia, Susenas March 2024, records 5.06 percent
of households in rented or contracted housing nationally and 21.30
percent in Jakarta. Kost supply has no discrete national bed count in
public sources and runs largely informal, cash based, and without formal
contracts (Everything Coliving, State of Coliving Indonesia 2026,
accessed 16 December 2026,
https://www.everythingcoliving.com/state-of-coliving-indonesia). Deposit
guidance updated 15 October 2026 describes the deposit as tenant money
held as a guarantee and names missing records as the usual root of
return disputes
(https://infohukum.com/artikel/kost-dan-kontrakan-deposit-dan-perselisihan).
No market size figure is claimed, because secondary listing counts
conflict and carry no consistent denominator.

Code quality, 20 points: the state machine, transaction builders, guardian,
server, and tests are separate modules with no signing code anywhere. The
property suite pins stroop conservation and cap rejection over generated cases, and the unit suite pins signer weights, thresholds, memo hash derivations, timebound
boundaries, cap boundaries, and guardian refusal on terminal states. The web
page accepts public keys only.

## Testnet run plan after approval

1. Create throwaway testnet accounts for tenant, landlord, arbiter, and escrow.
2. Fund them with Friendbot. Testnet XLM has no monetary value.
3. Build the deadline refund, then install the multisig setup that registers
   its hash as a pre-authorized signer.
4. Pay the deposit, record at least one rent month, then release with tenant
   and landlord signatures.
5. Publish every transaction hash with an explorer link in this README and
   replace the current status section with the verified hashes.
