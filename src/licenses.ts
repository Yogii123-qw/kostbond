// Dependency license gate for the public repository.
// This checks license metadata only. It is not legal advice, and it does
// not prove that a package ships the license text its metadata claims.

export const ALLOWED_LICENSES = new Set([
  "0BSD",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "Unlicense",
]);

const COPYLEFT = /(^|[^A-Z])(A?GPL|LGPL|MPL|EPL|CDDL|EUPL|OSL)(-|$|[^A-Z])/i;

export type LicenseVerdict = "allowed" | "copyleft" | "unknown";

export function classifyLicense(expression: unknown): LicenseVerdict {
  if (typeof expression !== "string" || expression.trim() === "") {
    return "unknown";
  }
  const parts = expression
    .replace(/[()]/g, " ")
    .split(/\s+(OR|AND)\s+/i)
    .filter((part) => !/^(OR|AND)$/i.test(part))
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return "unknown";
  const isOr = /\sOR\s/i.test(expression);
  const verdicts = parts.map((part): LicenseVerdict => {
    if (ALLOWED_LICENSES.has(part)) return "allowed";
    if (COPYLEFT.test(part)) return "copyleft";
    return "unknown";
  });
  // An OR expression lets the user pick one license, so one allowed
  // option is enough. An AND expression binds every part.
  if (isOr) return verdicts.includes("allowed") ? "allowed" : verdicts[0];
  if (verdicts.includes("copyleft")) return "copyleft";
  if (verdicts.includes("unknown")) return "unknown";
  return "allowed";
}

export interface PackageLicense {
  name: string;
  version: string;
  license: unknown;
}

export interface LicenseViolation extends PackageLicense {
  verdict: Exclude<LicenseVerdict, "allowed">;
}

export function auditPackages(packages: PackageLicense[]): LicenseViolation[] {
  const violations: LicenseViolation[] = [];
  for (const pkg of packages) {
    const verdict = classifyLicense(pkg.license);
    if (verdict !== "allowed") violations.push({ ...pkg, verdict });
  }
  return violations;
}
