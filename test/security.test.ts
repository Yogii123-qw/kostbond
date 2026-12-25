import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { createKostBondServer, RateLimiter } from "../src/server.js";
import { validatePrepareBody } from "../src/prepare.js";

async function withServer(fn: (base: string) => Promise<void>): Promise<void> {
  const server = createKostBondServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("security headers are present on static, API, and error responses", async () => {
  await withServer(async (base) => {
    for (const res of [
      await fetch(`${base}/`),
      await fetch(`${base}/missing.txt`),
      await fetch(`${base}/api/prepare`, { method: "DELETE" }),
    ]) {
      assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'self'/);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.equal(res.headers.get("referrer-policy"), "no-referrer");
      await res.text();
    }
  });
});

test("missing files and traversal attempts leak no filesystem path", async () => {
  await withServer(async (base) => {
    for (const path of ["/missing.txt", "/%2e%2e/package.json", "/index.html%00.png", "/%"]) {
      const res = await fetch(base + path);
      const body = await res.text();
      assert.ok([400, 403, 404].includes(res.status), `${path} ${res.status}`);
      assert.ok(!body.includes("/ho" + "me/"), body);
      assert.ok(!body.includes("ENOENT"), body);
    }
  });
});

test("method and content type checks are exact", async () => {
  await withServer(async (base) => {
    const del = await fetch(`${base}/api/prepare`, { method: "DELETE" });
    assert.equal(del.status, 405);
    assert.equal(del.headers.get("allow"), "POST");
    await del.text();
    const wrongType = await fetch(`${base}/api/prepare`, {
      method: "POST",
      headers: { "content-type": "application/jsonx" },
      body: "{}",
    });
    assert.equal(wrongType.status, 415);
    await wrongType.text();
    const head = await fetch(`${base}/`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  });
});

test("oversized bodies are rejected and the server stays up", async () => {
  await withServer(async (base) => {
    const big = await fetch(`${base}/api/prepare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ x: "a".repeat(20000) }),
    });
    assert.equal(big.status, 413);
    await big.text();
    const after = await fetch(`${base}/`);
    assert.equal(after.status, 200);
    await after.text();
  });
});

test("rate limiter blocks after the limit and resets after the window", () => {
  const limiter = new RateLimiter(3, 1000);
  assert.equal(limiter.allow("a", 0), true);
  assert.equal(limiter.allow("a", 1), true);
  assert.equal(limiter.allow("a", 2), true);
  assert.equal(limiter.allow("a", 3), false);
  assert.equal(limiter.allow("b", 3), true);
  assert.equal(limiter.allow("a", 1001), true);
});

test("validator caps field length and unknown field echo", () => {
  assert.throws(
    () => validatePrepareBody({ kind: "deposit", ["x".repeat(200)]: 1 }),
    /^Error: Unknown field$/,
  );
  assert.throws(
    () =>
      validatePrepareBody({
        kind: "deposit",
        agreementId: "a".repeat(300),
        tenantPublicKey: "G",
        landlordPublicKey: "G",
        arbiterPublicKey: "G",
        escrowPublicKey: "G",
        depositXlm: "1",
        maxDeductionXlm: "0",
        leaseEnd: "2027-06-01T00:00:00Z",
        disputeWindowEnd: "2027-06-15T00:00:00Z",
        sequence: "1",
      }),
    /at most 256/,
  );
});
