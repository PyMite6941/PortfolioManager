import { DATETIME_PATTERN, DEFAULT_RISK_SETTINGS, type Execution, type JournalEntry } from "./trading";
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
  return validateVault(JSON.parse(new TextDecoder().decode(plaintext)));
}

function isFiniteNumber(value: unknown, minimum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum;
}

function optionalText(value: unknown, maxLength: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > maxLength) throw new Error("The encrypted vault contains an invalid journal entry.");
  return value;
}

/** Checks every field of a decrypted vault and upgrades version 1 vaults to version 2. */
export function validateVault(value: unknown): VaultData {
  if (
    typeof value !== "object" || value === null ||
    !("version" in value) || (value.version !== 1 && value.version !== 2) ||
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
  if (value.version === 1) {
    return { version: 2, currency: value.currency, holdings, executions: [], journal: {}, settings: { ...DEFAULT_RISK_SETTINGS } };
  }

  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.executions)) throw new Error("The encrypted vault is missing its trade history.");
  const executions: Execution[] = record.executions.map((item: unknown) => {
    const execution = item as Record<string, unknown>;
    if (
      typeof item !== "object" || item === null ||
      typeof execution.id !== "string" || execution.id.length < 1 || execution.id.length > 300 ||
      typeof execution.symbol !== "string" || execution.symbol.length < 1 || execution.symbol.length > 15 ||
      (execution.side !== "buy" && execution.side !== "sell") ||
      !isFiniteNumber(execution.quantity, 0) || execution.quantity === 0 ||
      !isFiniteNumber(execution.price, 0) || !isFiniteNumber(execution.fee, 0) ||
      typeof execution.executedAt !== "string" || !DATETIME_PATTERN.test(execution.executedAt)
    ) {
      throw new Error("The encrypted vault contains an invalid trade execution.");
    }
    return {
      id: execution.id,
      symbol: execution.symbol,
      side: execution.side,
      quantity: execution.quantity,
      price: execution.price,
      fee: execution.fee,
      executedAt: execution.executedAt,
    };
  });
  if (new Set(executions.map((execution) => execution.id)).size !== executions.length) {
    throw new Error("The encrypted vault contains duplicate executions.");
  }

  if (typeof record.journal !== "object" || record.journal === null || Array.isArray(record.journal)) {
    throw new Error("The encrypted vault has an invalid journal.");
  }
  const journal: Record<string, JournalEntry> = {};
  for (const [tradeId, item] of Object.entries(record.journal as Record<string, unknown>)) {
    if (tradeId.length > 300 || typeof item !== "object" || item === null) throw new Error("The encrypted vault contains an invalid journal entry.");
    const entry = item as Record<string, unknown>;
    const cleaned: JournalEntry = {};
    const setup = optionalText(entry.setup, 60);
    const mistake = optionalText(entry.mistake, 60);
    const notes = optionalText(entry.notes, 4000);
    if (setup !== undefined) cleaned.setup = setup;
    if (mistake !== undefined) cleaned.mistake = mistake;
    if (notes !== undefined) cleaned.notes = notes;
    journal[tradeId] = cleaned;
  }

  const settings = record.settings as Record<string, unknown> | null;
  if (
    typeof settings !== "object" || settings === null ||
    !isFiniteNumber(settings.accountSize, 0) ||
    !isFiniteNumber(settings.riskPercent, 0) || settings.riskPercent > 100 ||
    !isFiniteNumber(settings.dailyLossLimit, 0)
  ) {
    throw new Error("The encrypted vault has invalid risk settings.");
  }

  return {
    version: 2,
    currency: value.currency,
    holdings,
    executions,
    journal,
    settings: { accountSize: settings.accountSize, riskPercent: settings.riskPercent, dailyLossLimit: settings.dailyLossLimit },
  };
}
