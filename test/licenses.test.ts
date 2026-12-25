import assert from "node:assert/strict";
import test from "node:test";
import { auditPackages, classifyLicense } from "../src/licenses.js";

test("permissive licenses used by the dependency tree are allowed", () => {
  assert.equal(classifyLicense("MIT"), "allowed");
  assert.equal(classifyLicense("Apache-2.0"), "allowed");
  assert.equal(classifyLicense("BSD-3-Clause"), "allowed");
  assert.equal(classifyLicense("(MIT OR Apache-2.0)"), "allowed");
});

test("copyleft licenses are rejected, including inside AND expressions", () => {
  assert.equal(classifyLicense("GPL-3.0-only"), "copyleft");
  assert.equal(classifyLicense("AGPL-3.0-or-later"), "copyleft");
  assert.equal(classifyLicense("MIT AND GPL-2.0-only"), "copyleft");
  // OR lets the user pick the permissive side.
  assert.equal(classifyLicense("MIT OR GPL-2.0-only"), "allowed");
});

test("missing or unrecognized license metadata is unknown, never allowed", () => {
  assert.equal(classifyLicense(undefined), "unknown");
  assert.equal(classifyLicense(""), "unknown");
  assert.equal(classifyLicense("SEE LICENSE IN LICENSE.txt"), "unknown");
  assert.equal(classifyLicense({ type: "MIT" }), "unknown");
});

test("audit reports only violating packages with their verdict", () => {
  const violations = auditPackages([
    { name: "clean", version: "1.0.0", license: "MIT" },
    { name: "fork-without-license", version: "2.0.0", license: undefined },
    { name: "copyleft-dep", version: "3.0.0", license: "LGPL-3.0-only" },
  ]);
  assert.deepEqual(
    violations.map((v) => [v.name, v.verdict]),
    [
      ["fork-without-license", "unknown"],
      ["copyleft-dep", "copyleft"],
    ],
  );
});
