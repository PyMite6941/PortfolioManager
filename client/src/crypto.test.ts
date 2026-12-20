import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decryptVault, deriveVaultKey, encryptVault } from "./crypto";
import type { VaultData } from "./types";

const sample: VaultData = {
  version: 1,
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
});
