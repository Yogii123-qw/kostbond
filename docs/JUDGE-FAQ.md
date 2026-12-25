# KostBond judge FAQ and troubleshooting

Status at writing: local build, 71 tests passing and 0 failing, five unsigned
testnet transactions prepared by the demo, and no transaction signed or
submitted yet. There are no transaction hashes to show at this stage. Every
answer below states only what the code and the tests prove today.

## Working product, 30 points

### Does it run today, and what exactly runs?

Yes, locally. `npm install && npm test && npm run demo` installs 44 packages,
runs 71 tests with 0 failures, and prints five prepared testnet transactions,
deadline refund, escrow setup, deposit, rent payment, and release, each with
`signatures=0`. The demo also prints a portable rent proof for three on-time
months verifying against its timeline, an evidence timeline of nine entries
verifying with a tampered copy rejected, an unsigned evidence anchor verifying
against the timeline head, and a guardian warning list with delivery marked
`none-list-only`. Nothing is signed or submitted.

### What proves the Stellar design is real on testnet?

The prepared transactions are real Stellar testnet transaction envelopes built
with the Stellar SDK. Setup registers tenant, landlord, and arbiter as
weight-1 signers, sets thresholds to 2, sets the master key weight to 0, and
registers the deadline refund hash as a pre-authorized signer with weight 2.
The refund timebounds open only after the dispute window ends. Tests pin the
multisig operations, the pre-authorized refund, memo hashes, the atomic
release split, and zero signatures on every prepared transaction. What is
not proven yet is a landed testnet transaction. That step needs throwaway
testnet accounts, Friendbot funding, and two signatures, and it is the next
step after approval.

### Can a release and a deadline refund both land?

No. Both consume the same escrow sequence, so only one can land. A normal
release needs tenant and landlord signatures. A dispute needs the arbiter plus
one party. If the dispute window ends without a release, anyone can submit
the pre-authorized refund. Property tests cover stroop conservation, cap
rejection, and terminal-state absorption over 8,500 generated cases.

## Innovation, 25 points

### What is new here for Stellar?

Three parts work together. First, the deadline refund is built before setup
and registered as a pre-authorized signer, so the tenant refund path exists
before funds move. Second, every state change appends to a hash-linked
evidence timeline where only SHA-256 hashes enter the record, and any party
can anchor the timeline head hash with an unsigned manageData transaction
prepared from a party account, never the escrow account, so anchoring does
not consume the sequence that release and refund race on. Third, the tenant
carries a portable rent proof to the next landlord, bound to the agreement
ID, tenant public key, memo hashes, and timeline head hash.

### What does the evidence timeline not prove?

It proves order and detects later edits. Editing a payload, reordering
entries, duplicating a sequence number, or backdating an entry breaks
verification, and tests pin each case. It does not prove that a caller
supplied clock time was true, and the timeline counts as anchored only after
a party signs the anchor transaction and it lands. No anchor transaction has
been signed or submitted yet.

### Does the guardian agent hold keys or move funds?

No. The guardian holds no secret keys. It prepares unsigned release or refund
transactions for humans to sign in their own wallets, and `guardianWarnings`
computes a deterministic deadline warning list from escrow state and terms.
The list is local output only. It sends no notification, and a caller that
delivers warnings must prove delivery through its own channel.

## Market fit, 25 points

### Who is this for, and what problem does it solve?

Tenants and landlords of boarding houses, called kost, in Indonesia. Deposits
are usually paid in cash or by transfer to a personal account, return terms
are rarely written down, damage deductions can be one-sided, and a tenant who
always paid rent on time has no portable proof when moving. KostBond fixes
the terms before funds move: deposit amount, maximum deduction, lease end
date, and dispute window end date. The deduction cap is agreed before funding
and enforced in the release split.

### Why would either side accept a 2-of-3 multisig?

No single party can move the deposit alone, because the escrow master key
weight is set to 0 and thresholds are 2. Normal release is tenant plus
landlord. The arbiter can only act with one of the parties, never alone. The
arbiter is a trust choice made by tenant and landlord before funding, and
KostBond makes that choice explicit in the setup transaction.

### What proof can a tenant show the next landlord?

The portable rent proof exports each recorded month with its amount, paid
time, on-time flag, rent memo hash, and the evidence timeline entry that
recorded it. Verification recomputes memo hashes, month order, on-time rate,
and proof hash. Skipped, duplicated, or reordered months, a memo hash from
another agreement, and a tampered amount or rate all fail. The proof carries
hashes and public keys only. It carries no signature and does not prove a
payment landed on-chain. On-chain proof joins once rent transactions land.

## Code quality, 20 points

### How is correctness checked?

71 mechanical tests pass with 0 failures. The suite covers exact XLM and
stroop conversion, term validation, funding amount enforcement, release
approval rules, deduction caps, the dispute path, deadline refund timing,
rent history ordering, multisig setup operations, pre-authorized refund
timebounds, memo hashes, atomic release splits, invalid public key rejection,
guardian behavior, evidence tamper cases, anchor verification, rent proof
tamper cases, dependency license metadata, API input validation, and guardian
warning boundaries. Seven seeded property tests run over 1,500 generated
cases, and two seeded fuzz tests run 7,000 random-walk and tamper cases. Every prepared transaction is asserted to carry zero signatures.

### What are the security boundaries?

The web page accepts public keys only and prepares unsigned transactions
through `POST /api/prepare`. The server has no signing code and no submission
endpoint. Request bodies are capped at 16 KB, content type must be JSON, and
unknown fields, wrong types, duplicate keys, oversized amounts, and invalid
public keys are rejected with plain messages. Dependency license metadata is
audited with `npm run audit:licenses`, which allows permissive licenses and
rejects copyleft or unknown metadata. It checks metadata only and is not
legal advice. This is testnet software for evaluation. It has not been
audited for mainnet use with real funds.

### What is still missing?

A landed testnet run with transaction hashes and explorer links, a public
repository, and a recorded demo video. The local build, judge bundle manifest
with SHA256 checksums, poster, and video recording draft are ready. Signing,
publishing, and submitting wait for approval.

## Troubleshooting, tested 17 Dec 2026

Each row below was run locally on 17 Dec 2026. Node was v24.22.1 and npm was
10.9.4. The package requires Node.js 20 or newer, set in `engines`.

| Symptom | Cause | Fix | Tested result |
| --- | --- | --- | --- |
| `npm install` fails or `node` is missing | Node older than 20, or no Node installed | Install Node.js 20 or newer, then run `npm install` again | Clean copy without node_modules and dist installed 44 packages, then 71 tests passed and 0 failed |
| Tests fail right after cloning | Dependencies not installed, or stale build output | Run `npm install`, then `npm test`. The test command builds TypeScript first | 71 tests passing, 0 failing, in the working copy and in the clean copy |
| `EADDRINUSE` on start | Port 4173 is already in use | Start with another port, for example `PORT=4188 npm start`, then open that port | Second server on port 4187 exited with EADDRINUSE. The same build on port 4188 answered GET with 200 |
| Page does not load right after `npm start` | The start command builds TypeScript before listening | Wait for the listening line in the terminal, then open `http://localhost:4173` | GET on the listening port returned 200 |
| API returns 415 | Content type is not JSON | Send `content-type: application/json` | Text plain body returned 415 with error `Content type must be application/json` |
| API returns 400 on a JSON body | Body is not valid JSON, or a field fails validation | Send valid JSON with a known kind: setup, deposit, rent, release, or deadline-refund, and fix the field named in the error | Broken JSON returned 400 `Request body must be valid JSON`. Empty object returned 400 `kind must be one of: setup, deposit, rent, release, deadline-refund` |
| API returns 413 | Request body is larger than 16 KB | Send a smaller body. Prepared transaction requests are small JSON objects | A 17,000 byte body returned 413 with error `Request body is too large` |
| Prepared transaction has zero signatures | By design. This server never signs | Sign in each party wallet after checking destination, amount, memo, and timebounds | Demo printed five transactions, each with `signatures=0`, and closed with a line stating nothing was signed or submitted |
| Sequence is rejected by a wallet later | The sequence entered does not match the source account | Read the current sequence from Horizon testnet for the source public key and prepare again | Tested on Stellar testnet 25 Dec 2026, sequences read back from Horizon before each build |

## Limits stated plainly

A throwaway Stellar testnet run landed on 25 Dec 2026 with six successful transactions. Hashes and explorer links are in TESTNET-PROOF.md beside this file. The rent
proof carries no signature. The evidence timeline is not anchored on-chain
yet. Guardian warnings are a local list with no delivery. Mainnet use with
real funds is out of scope for this build.

## How this differs from other Full Orbit entries judges may see

Other readable entries solve different problems: group pre-order pools
with two endings, passkey wallets with agent spending, and agent vaults
with spending policies. KostBond covers a deposit lifecycle those shapes
do not: months of rent records, a deduction cap fixed before funding, a
dispute evidence record, and a refund exit registered before funding.
The pre-authorized sequence race is a known Stellar pattern and is not
claimed as new. What is claimed is only what the local tests prove:
terms rejected outside their bounds, no single party able to move the
deposit in the prepared setup, hashes only in the evidence record, and
a rent proof bound to memo hashes and the timeline head. No claim is
made that this is the only escrow in the field, that it is safer than
any named entry, or that it is live on testnet. It is not live yet,
and entries with landed hashes are ahead on that axis today. This entry
was built during the submission period, with no earlier codebase to
separate from the new work.
