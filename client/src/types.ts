import type { Execution, JournalEntry, RiskSettings } from "./trading";

export type HoldingType = "Stock" | "ETF" | "Crypto" | "Bond" | "Cash" | "Other";

export interface Holding {
  id: string;
  symbol: string;
  name: string;
  type: HoldingType;
  quantity: number;
  averageCost: number;
  currentPrice: number;
}

/** Everything inside the encrypted vault. Version 1 vaults are upgraded to version 2 when opened. */
export interface VaultData {
  version: 2;
  currency: string;
  holdings: Holding[];
  executions: Execution[];
  journal: Record<string, JournalEntry>;
  settings: RiskSettings;
}

export interface User {
  id: string;
  email: string;
  vaultSalt: string;
}

export interface VaultResponse {
  vaultSalt: string;
  revision: number;
  updatedAt: string | null;
  encrypted: { iv: string; ciphertext: string } | null;
}

export interface ApiError extends Error {
  status: number;
}
