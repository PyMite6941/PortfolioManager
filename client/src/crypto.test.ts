import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decryptVault, deriveVaultKey, encryptVault, validateVault } from "./crypto";
import type { VaultData } from "./types";

const sample: VaultData = {
  version: 2,
  currency: "USD",
  holdings: [{
    id: "holding-1",
    symbol: "ACME",
    name: "Acme Inc.",
    type: "Stock",
    quantity: 3,
    averageCost: 10,
    currentPrice: 12,
  }],
  executions: [{ id: "fill-1", symbol: "ACME", side: "buy", quantity: 3, price: 10, fee: 0.5, executedAt: "2026-12-18T09:30:00" }],
  journal: { "fill-1": { setup: "Breakout", notes: "Waited for the volume." } },
  settings: { accountSize: 25000, riskPercent: 1, dailyLossLimit: 500 },
};

describe("vault encryption", () => {
  it("round-trips portfolio data and creates a fresh nonce on every save", async () => {
    const key = await deriveVaultKey("a secure test passphrase", "dGVzdC1zYWx0LXN0cmluZw");
    const first = await encryptVault(key, sample);
    const second = await encryptVault(key, sample);

    assert.deepEqual(await decryptVault(key, first), sample);
    assert.notEqual(first.iv, second.iv);
    assert.notEqual(first.ciphertext, JSON.stringify(sample));
  });

  it("rejects a wrong key and authenticated-data tampering", async () => {
    const salt = "dGVzdC1zYWx0LXN0cmluZw";
    const key = await deriveVaultKey("correct passphrase", salt);
    const wrongKey = await deriveVaultKey("incorrect passphrase", salt);
    const encrypted = await encryptVault(key, sample);

    await assert.rejects(decryptVault(wrongKey, encrypted));
    await assert.rejects(decryptVault(key, { ...encrypted, ciphertext: `${encrypted.ciphertext.slice(0, -1)}A` }));
  });

  it("preserves the vault when rotating its passphrase", async () => {
    const salt = "dGVzdC1zYWx0LXN0cmluZw";
    const oldKey = await deriveVaultKey("previous secure passphrase", salt);
    const newKey = await deriveVaultKey("replacement secure passphrase", salt);
    const oldCiphertext = await encryptVault(oldKey, sample);
    const plaintext = await decryptVault(oldKey, oldCiphertext);
    const newCiphertext = await encryptVault(newKey, plaintext);

    assert.deepEqual(await decryptVault(newKey, newCiphertext), sample);
    await assert.rejects(decryptVault(oldKey, newCiphertext));
  });

  it("upgrades a version 1 vault without losing holdings", () => {
    const upgraded = validateVault({ version: 1, currency: "USD", holdings: sample.holdings });
    assert.equal(upgraded.version, 2);
    assert.deepEqual(upgraded.holdings, sample.holdings);
    assert.deepEqual(upgraded.executions, []);
    assert.equal(upgraded.settings.riskPercent, 1);
  });

  it("rejects an invalid execution", () => {
    assert.throws(() => validateVault({ ...sample, executions: [{ ...sample.executions[0], executedAt: "yesterday" }] }));
  });
});
