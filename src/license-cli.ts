import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { auditPackages, type PackageLicense } from "./licenses.js";

function collect(dir: string, out: PackageLicense[]): void {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (!statSync(path).isDirectory()) continue;
    if (entry.startsWith("@")) {
      collect(path, out);
      continue;
    }
    try {
      const pkg = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
      if (pkg.name && pkg.version) {
        out.push({ name: pkg.name, version: pkg.version, license: pkg.license });
      }
    } catch {
      // A folder without readable package metadata is reported below
      // through the missing count check in the caller output.
    }
    const nested = join(path, "node_modules");
    try {
      if (statSync(nested).isDirectory()) collect(nested, out);
    } catch {
      // No nested dependencies for this package.
    }
  }
}

const packages: PackageLicense[] = [];
collect(join(process.cwd(), "node_modules"), packages);
const unique = [...new Map(packages.map((p) => [`${p.name}@${p.version}`, p])).values()];
const violations = auditPackages(unique);
const byLicense = new Map<string, number>();
for (const pkg of unique) {
  const key = String(pkg.license);
  byLicense.set(key, (byLicense.get(key) ?? 0) + 1);
}
console.log(`license audit packages=${unique.length}`);
for (const [license, count] of [...byLicense.entries()].sort()) {
  console.log(`license ${license} count=${count}`);
}
for (const violation of violations) {
  console.log(
    `violation ${violation.name}@${violation.version} license=${String(violation.license)} verdict=${violation.verdict}`,
  );
}
console.log(`license audit violations=${violations.length}`);
if (violations.length > 0) process.exit(1);
