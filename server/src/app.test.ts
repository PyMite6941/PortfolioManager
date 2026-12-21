import assert from "node:assert/strict";
import { once } from "node:events";
import { afterEach, describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import { createApp } from "./app";
import { createDatabase } from "./db";

const APP_ORIGIN = "http://localhost:5173";
const servers: Array<{ close: (callback: (error?: Error) => void) => void }> = [];
const databases: Array<ReturnType<typeof createDatabase>> = [];

async function setup(production = false, allowRegistration = true) {
  const db = createDatabase(":memory:");
  databases.push(db);
  const server = createApp({ db, appOrigin: APP_ORIGIN, production, allowRegistration }).listen(0);
  servers.push(server);
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  return {
    db,
    origin: `http://127.0.0.1:${port}`,
    request: (path: string, init?: RequestInit) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        ...init,
        headers: { Origin: APP_ORIGIN, ...init?.headers },
      }),
  };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  })));
  databases.splice(0).forEach((db) => db.close());
});

describe("PortfolioManager API", () => {
  it("reports an anonymous session without returning an authorization error", async () => {
    const app = await setup();
    const response = await app.request("/api/auth/me");
    assert.equal(response.status, 200);
    assert.equal(await response.json(), null);
  });

  it("uses secure session cookies in production", async () => {
    const app = await setup(true);
    const registration = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "secure@example.com", password: "a-very-long-account-password" }),
    });
    assert.equal(registration.status, 201);
    assert.match(registration.headers.get("set-cookie") ?? "", /Secure/);
    assert.match(registration.headers.get("strict-transport-security") ?? "", /max-age=/);
  });

  it("authenticates, stores ciphertext only, and rejects stale vault writes", async () => {
    const app = await setup();
    const registration = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "hello@example.com", password: "a-very-long-account-password" }),
    });
    assert.equal(registration.status, 201);
    const user = await registration.json() as { id: string; vaultSalt: string };
    const cookie = registration.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    assert.match(registration.headers.get("set-cookie") ?? "", /HttpOnly/);
    assert.match(registration.headers.get("set-cookie") ?? "", /SameSite=Strict/);

    const login = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "hello@example.com", password: "a-very-long-account-password" }),
    });
    assert.equal(login.status, 200);
    assert.equal((await login.json() as { id: string }).id, user.id);
    const rejectedLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "hello@example.com", password: "wrong-password-123" }),
    });
    assert.equal(rejectedLogin.status, 401);

    const before = await app.request("/api/vault", { headers: { Cookie: cookie } });
    assert.equal(before.status, 200);
    assert.equal((await before.json() as { revision: number }).revision, 0);

    const payload = { iv: "abcdefghijklmnop", ciphertext: "Y2lwaGVydGV4dA", expectedRevision: 0 };
    const saved = await app.request("/api/vault", {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json() as { revision: number }).revision, 1);

    const conflict = await app.request("/api/vault", {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(conflict.status, 409);

    const stored = app.db.prepare("SELECT iv, ciphertext FROM vaults WHERE user_id = ?").get(user.id) as {
      iv: string; ciphertext: string;
    };
    assert.deepEqual(stored, { iv: payload.iv, ciphertext: payload.ciphertext });
    const account = app.db.prepare("SELECT password_hash AS passwordHash, vault_salt AS vaultSalt FROM users WHERE id = ?")
      .get(user.id) as { passwordHash: string; vaultSalt: string };
    assert.notEqual(account.passwordHash, "a-very-long-account-password");
    assert.equal(account.vaultSalt, user.vaultSalt);
  });

  it("rejects cross-origin writes and malformed encrypted payloads", async () => {
    const app = await setup();
    const deniedOrigin = await fetch(`${app.origin}/api/auth/register`, {
      method: "POST",
      headers: { Origin: "https://untrusted.example", "Content-Type": "application/json" },
      body: JSON.stringify({ email: "blocked@example.com", password: "a-very-long-account-password" }),
    });
    assert.equal(deniedOrigin.status, 403);

    const registration = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "valid@example.com", password: "a-very-long-account-password" }),
    });
    const cookie = registration.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    const invalid = await app.request("/api/vault", {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ iv: "short", ciphertext: "plaintext", expectedRevision: 0 }),
    });
    assert.equal(invalid.status, 400);
  });

  it("returns an explicit payload-too-large response", async () => {
    const app = await setup();
    const response = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "x@example.com", password: "x".repeat(1_100_000) }),
    });
    assert.equal(response.status, 413);
    assert.deepEqual(await response.json(), { error: "Request body is too large." });
  });

  it("refuses new accounts when registration is turned off", async () => {
    const app = await setup(false, false);
    const response = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "late@example.com", password: "a-very-long-account-password" }),
    });
    assert.equal(response.status, 403);
  });

  it("gives the same answer for an unknown email and a wrong password", async () => {
    const app = await setup();
    await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "known@example.com", password: "a-very-long-account-password" }),
    });
    const unknown = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.com", password: "a-very-long-account-password" }),
    });
    const wrong = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "known@example.com", password: "wrong-password-123" }),
    });
    assert.equal(unknown.status, 401);
    assert.deepEqual(await unknown.json(), await wrong.json());
  });

  it("accepts a vault larger than the general body limit", async () => {
    const app = await setup();
    const registration = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "big@example.com", password: "a-very-long-account-password" }),
    });
    const cookie = registration.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    const saved = await app.request("/api/vault", {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ iv: "abcdefghijklmnop", ciphertext: "A".repeat(2_000_000), expectedRevision: 0 }),
    });
    assert.equal(saved.status, 200);
  });
});
