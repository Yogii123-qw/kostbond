import { createHash } from "node:crypto";

export type EvidenceActor = "tenant" | "landlord" | "arbiter" | "guardian" | "system";

export type EvidenceKind =
  | "terms-fixed"
  | "deposit-funded"
  | "rent-recorded"
  | "dispute-opened"
  | "dispute-evidence"
  | "dispute-resolved"
  | "released"
  | "deadline-refunded";

export interface EvidenceEntry {
  seq: number;
  agreementId: string;
  kind: EvidenceKind;
  actor: EvidenceActor;
  atUnix: number;
  payloadHashHex: string;
  prevHashHex: string;
  entryHashHex: string;
}

export type EvidenceTimeline = EvidenceEntry[];

const HEX64 = /^[0-9a-f]{64}$/;

const ALLOWED_ACTORS: Record<EvidenceKind, EvidenceActor[]> = {
  "terms-fixed": ["system"],
  "deposit-funded": ["tenant"],
  "rent-recorded": ["tenant"],
  "dispute-opened": ["tenant", "landlord"],
  "dispute-evidence": ["tenant", "landlord", "arbiter"],
  "dispute-resolved": ["arbiter"],
  released: ["tenant", "landlord"],
  "deadline-refunded": ["guardian"],
};

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function hashEvidencePayload(text: string): string {
  if (!text.trim()) throw new Error("Evidence payload is required");
  if (text.length > 10_000) {
    throw new Error("Evidence payload must be at most 10000 characters");
  }
  return sha256Hex(text);
}

export function evidenceGenesisHash(agreementId: string): string {
  if (!agreementId.trim()) throw new Error("agreementId is required");
  if (agreementId.length > 128) {
    throw new Error("agreementId must be at most 128 characters");
  }
  return sha256Hex(`kostbond:evidence-genesis:${agreementId}`);
}

function entryHash(entry: Omit<EvidenceEntry, "entryHashHex">): string {
  return sha256Hex(
    JSON.stringify([
      "kostbond-evidence-v1",
      entry.seq,
      entry.agreementId,
      entry.kind,
      entry.actor,
      entry.atUnix,
      entry.payloadHashHex,
      entry.prevHashHex,
    ]),
  );
}

export function appendEvidence(
  timeline: EvidenceTimeline,
  input: {
    agreementId: string;
    kind: EvidenceKind;
    actor: EvidenceActor;
    atUnix: number;
    payloadHashHex: string;
  },
): EvidenceTimeline {
  if (!ALLOWED_ACTORS[input.kind].includes(input.actor)) {
    throw new Error(`Actor ${input.actor} cannot record ${input.kind}`);
  }
  if (!Number.isInteger(input.atUnix) || input.atUnix < 0) {
    throw new Error("atUnix must be a non-negative integer");
  }
  if (!HEX64.test(input.payloadHashHex)) {
    throw new Error("payloadHashHex must be 64 lowercase hex characters");
  }
  const last = timeline[timeline.length - 1];
  if (last && last.agreementId !== input.agreementId) {
    throw new Error("Evidence timeline belongs to a different agreement");
  }
  if (last && input.atUnix < last.atUnix) {
    throw new Error("Evidence time cannot move backwards");
  }
  const entry: Omit<EvidenceEntry, "entryHashHex"> = {
    seq: timeline.length + 1,
    agreementId: input.agreementId,
    kind: input.kind,
    actor: input.actor,
    atUnix: input.atUnix,
    payloadHashHex: input.payloadHashHex,
    prevHashHex: last ? last.entryHashHex : evidenceGenesisHash(input.agreementId),
  };
  return [...timeline, { ...entry, entryHashHex: entryHash(entry) }];
}

export type EvidenceVerification =
  | { ok: true; entries: number; headHashHex: string | null }
  | { ok: false; atSeq: number; reason: string };

/**
 * Recomputes every link. The chain proves order and detects edits after the
 * fact. It does not prove that a caller supplied clock time was true, and it
 * carries hashes only, never evidence text.
 */
export function verifyEvidenceTimeline(
  timeline: EvidenceTimeline,
  expectedAgreementId?: string,
): EvidenceVerification {
  let prevHashHex: string | null = null;
  let prevAtUnix = 0;
  for (let index = 0; index < timeline.length; index += 1) {
    const entry = timeline[index];
    const seq = index + 1;
    if (entry.seq !== seq) {
      return { ok: false, atSeq: seq, reason: "Sequence is not contiguous" };
    }
    if (expectedAgreementId && entry.agreementId !== expectedAgreementId) {
      return { ok: false, atSeq: seq, reason: "Agreement does not match" };
    }
    if (index > 0 && entry.agreementId !== timeline[0].agreementId) {
      return { ok: false, atSeq: seq, reason: "Agreement changes mid-chain" };
    }
    if (!ALLOWED_ACTORS[entry.kind]?.includes(entry.actor)) {
      return { ok: false, atSeq: seq, reason: "Actor cannot record this kind" };
    }
    if (!Number.isInteger(entry.atUnix) || entry.atUnix < prevAtUnix) {
      return { ok: false, atSeq: seq, reason: "Time moves backwards" };
    }
    if (!HEX64.test(entry.payloadHashHex) || !HEX64.test(entry.prevHashHex)) {
      return { ok: false, atSeq: seq, reason: "Hash field is malformed" };
    }
    const expectedPrev =
      index === 0 ? evidenceGenesisHash(entry.agreementId) : prevHashHex;
    if (entry.prevHashHex !== expectedPrev) {
      return { ok: false, atSeq: seq, reason: "Previous hash link is broken" };
    }
    if (entry.entryHashHex !== entryHash(entry)) {
      return { ok: false, atSeq: seq, reason: "Entry hash does not recompute" };
    }
    prevHashHex = entry.entryHashHex;
    prevAtUnix = entry.atUnix;
  }
  return { ok: true, entries: timeline.length, headHashHex: prevHashHex };
}

export function exportEvidenceTimeline(timeline: EvidenceTimeline): string {
  const check = verifyEvidenceTimeline(timeline);
  if (!check.ok) {
    throw new Error(`Refusing to export a broken timeline at seq ${check.atSeq}: ${check.reason}`);
  }
  return JSON.stringify(
    {
      format: "kostbond-evidence-v1",
      agreementId: timeline[0]?.agreementId ?? null,
      entries: timeline,
      headHashHex: check.headHashHex,
    },
    null,
    2,
  );
}
