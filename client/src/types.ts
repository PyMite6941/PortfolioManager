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

export interface VaultData {
  version: 1;
  currency: string;
  holdings: Holding[];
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
