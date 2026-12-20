import type { Holding, VaultData } from "./types";

const PBKDF2_ITERATIONS = 600_000;
const AAD = new TextEncoder().encode("PortfolioManager:v1");
const HOLDING_TYPES: ReadonlyArray<string> = ["Stock", "ETF", "Crypto", "Bond", "Cash", "Other"];
const CURRENCIES = new Set(["USD", "EUR", "GBP", "JPY", "CAD", "AUD", "CHF"]);

function isHoldingType(value: unknown): value is Holding["type"] {
  return typeof value === "string" && HOLDING_TYPES.includes(value);
}

function toArrayBuffer(value: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(value.byteLength);
  new Uint8Array(buffer).set(value);
  return buffer;
}

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function encodeBase64Url(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function deriveVaultKey(passphrase: string, salt: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: toArrayBuffer(decodeBase64Url(salt)), iterations: PBKDF2_ITERATIONS },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptVault(key: CryptoKey, data: VaultData): Promise<{ iv: string; ciphertext: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, plaintext);
  return { iv: encodeBase64Url(iv), ciphertext: encodeBase64Url(new Uint8Array(ciphertext)) };
}

export async function decryptVault(
  key: CryptoKey,
  encrypted: { iv: string; ciphertext: string },
): Promise<VaultData> {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(decodeBase64Url(encrypted.iv)), additionalData: AAD },
    key,
    toArrayBuffer(decodeBase64Url(encrypted.ciphertext)),
  );
  const value: unknown = JSON.parse(new TextDecoder().decode(plaintext));
  if (
    typeof value !== "object" || value === null ||
    !("version" in value) || value.version !== 1 ||
    !("currency" in value) || typeof value.currency !== "string" || !CURRENCIES.has(value.currency) ||
    !("holdings" in value) || !Array.isArray(value.holdings)
  ) {
    throw new Error("The encrypted vault has an unsupported or invalid format.");
  }
  const holdings = value.holdings.map((holding: unknown) => {
    if (
      typeof holding !== "object" || holding === null ||
      !("id" in holding) || typeof holding.id !== "string" || holding.id.length < 1 || holding.id.length > 80 ||
      !("symbol" in holding) || typeof holding.symbol !== "string" || holding.symbol.length < 1 || holding.symbol.length > 15 ||
      !("name" in holding) || typeof holding.name !== "string" || holding.name.length < 1 || holding.name.length > 80 ||
      !("type" in holding) || !isHoldingType(holding.type) ||
      !("quantity" in holding) || typeof holding.quantity !== "number" || !Number.isFinite(holding.quantity) || holding.quantity <= 0 ||
      !("averageCost" in holding) || typeof holding.averageCost !== "number" || !Number.isFinite(holding.averageCost) || holding.averageCost < 0 ||
      !("currentPrice" in holding) || typeof holding.currentPrice !== "number" || !Number.isFinite(holding.currentPrice) || holding.currentPrice < 0
    ) {
      throw new Error("The encrypted vault contains an invalid holding.");
    }
    return {
      id: holding.id,
      symbol: holding.symbol,
      name: holding.name,
      type: holding.type,
      quantity: holding.quantity,
      averageCost: holding.averageCost,
      currentPrice: holding.currentPrice,
    };
  });
  if (new Set(holdings.map((holding) => holding.id)).size !== holdings.length) {
    throw new Error("The encrypted vault contains duplicate holding identifiers.");
  }
  return { version: 1, currency: value.currency, holdings };
}
