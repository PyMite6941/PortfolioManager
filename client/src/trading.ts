// Pure trading logic: CSV parsing, trade building, statistics and position sizing.
// Everything here runs in the browser on decrypted data, so the server never sees trades.

export type Side = "buy" | "sell";

/** One fill exactly as the broker reported it. Never edited after import. */
export interface Execution {
  id: string;
  symbol: string;
  side: Side;
  quantity: number;
  price: number;
  fee: number;
  /** Broker's local time, "YYYY-MM-DDTHH:mm:ss", with no time zone. */
  executedAt: string;
}

export interface JournalEntry {
  setup?: string;
  mistake?: string;
  notes?: string;
}

export interface RiskSettings {
  accountSize: number;
  riskPercent: number;
  dailyLossLimit: number;
}

/** A round trip: from flat, into a position, and back to flat. */
export interface Trade {
  id: string;
  symbol: string;
  direction: "long" | "short";
  openedAt: string;
  closedAt: string | null;
  quantity: number;
  entryAverage: number;
  exitAverage: number;
  grossPnl: number;
  fees: number;
  netPnl: number;
  executionIds: string[];
}

export const DEFAULT_RISK_SETTINGS: RiskSettings = { accountSize: 0, riskPercent: 1, dailyLossLimit: 0 };
export const DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const EPSILON = 1e-9;

/** Rounds to 1/10,000 of a cent so float noise like 0.30000000000000004 never shows up. */
export function roundMoney(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

// ---------------------------------------------------------------- CSV parsing

/** Parses CSV text into rows of cells. Handles quotes, escaped quotes, CRLF and a leading BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const input = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (quoted) {
      if (character === '"' && input[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === ",") {
      row.push(cell);
      cell = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && input[index + 1] === "\n") index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((value) => value.trim() !== ""));
}

export type ColumnField = "date" | "time" | "symbol" | "side" | "quantity" | "price" | "fee" | "id";
/** Column index for each field, or -1 when the file has no such column. */
export type ColumnMapping = Record<ColumnField, number>;

export const COLUMN_FIELDS: ReadonlyArray<{ field: ColumnField; label: string; required: boolean }> = [
  { field: "date", label: "Date (or date and time)", required: true },
  { field: "time", label: "Time, if in its own column", required: false },
  { field: "symbol", label: "Symbol", required: true },
  { field: "side", label: "Side (buy or sell)", required: false },
  { field: "quantity", label: "Quantity", required: true },
  { field: "price", label: "Fill price", required: true },
  { field: "fee", label: "Fees or commission", required: false },
  { field: "id", label: "Execution or order ID", required: false },
];

const HEADER_NAMES: Record<ColumnField, string[]> = {
  date: ["datetime", "executedat", "executiontime", "timestamp", "date", "tradedate", "executiondate", "filldate", "activitydate", "rundate", "filledat", "filledtime"],
  time: ["time", "filltime", "tradetime"],
  symbol: ["symbol", "ticker", "instrument", "security", "underlying"],
  side: ["side", "action", "buysell", "bs", "transactiontype", "type", "direction"],
  quantity: ["quantity", "qty", "shares", "filledqty", "filledquantity", "size"],
  price: ["price", "fillprice", "executionprice", "tradeprice", "avgprice", "averageprice", "avgfillprice"],
  fee: ["fee", "fees", "commission", "commissions", "commfee", "commfees", "commissionsandfees", "totalfees"],
  id: ["executionid", "execid", "fillid", "tradeid", "id", "orderid", "orderno", "ordernumber", "transactionid"],
};

function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Guesses which column holds each field from the header row. The user can correct it in the UI. */
export function detectColumns(headers: string[]): ColumnMapping {
  const normalized = headers.map(normalizeHeader);
  const used = new Set<number>();
  const mapping = {} as ColumnMapping;
  const order: ColumnField[] = ["date", "time", "symbol", "side", "quantity", "price", "fee", "id"];
  for (const field of order) {
    let found = -1;
    for (const name of HEADER_NAMES[field]) {
      const index = normalized.findIndex((header, position) => header === name && !used.has(position));
      if (index !== -1) {
        found = index;
        break;
      }
    }
    if (found !== -1) used.add(found);
    mapping[field] = found;
  }
  // A lone "Time" column that already holds the full date and time belongs in "date".
  if (mapping.date === -1 && mapping.time !== -1) {
    mapping.date = mapping.time;
    mapping.time = -1;
  }
  return mapping;
}

/** Parses "1,234.50", "$12.30", "(4.20)" and "-3". Returns NaN for anything else. */
export function parseNumber(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return Number.NaN;
  const negative = /^\(.*\)$/.test(trimmed);
  const cleaned = trimmed.replace(/[()$,\s]/g, "");
  if (!/^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i.test(cleaned)) return Number.NaN;
  const number = Number(cleaned);
  return negative ? -number : number;
}

function pad(value: number | string): string {
  return String(value).padStart(2, "0");
}

/**
 * Turns the common broker date formats into "YYYY-MM-DDTHH:mm:ss".
 * Accepts ISO dates, "YYYY-MM-DD HH:mm[:ss]", "MM/DD/YYYY [hh:mm[:ss] [AM|PM]]" and an optional separate time.
 */
export function parseDateTime(dateValue: string, timeValue = ""): string | null {
  const combined = `${dateValue.trim()} ${timeValue.trim()}`.trim().replace(/\s+as of.*$/i, "");
  let year: number, month: number, day: number;
  let rest: string;
  const iso = combined.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T\s]?(.*)$/);
  const us = combined.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s*(.*)$/);
  if (iso) {
    [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    rest = iso[4];
  } else if (us) {
    [month, day, year] = [Number(us[1]), Number(us[2]), Number(us[3])];
    if (year < 100) year += 2000;
    rest = us[4];
  } else {
    return null;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let hours = 0, minutes = 0, seconds = 0;
  const timeText = rest.replace(/(\.\d+)?(z|[+-]\d{2}:?\d{2})?$/i, "").trim();
  if (timeText) {
    const time = timeText.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i);
    if (!time) return null;
    hours = Number(time[1]);
    minutes = Number(time[2]);
    seconds = Number(time[3] ?? 0);
    const meridiem = time[4]?.toLowerCase();
    if (meridiem === "pm" && hours < 12) hours += 12;
    if (meridiem === "am" && hours === 12) hours = 0;
    if (hours > 23 || minutes > 59 || seconds > 59) return null;
  }
  return `${year}-${pad(month)}-${pad(day)}T${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

/** Reads a buy/sell word in the many ways brokers write it. */
export function parseSide(value: string): Side | null {
  const text = value.trim().toLowerCase();
  if (!text) return null;
  if (/buy to cover|^bot$|^b$|buy|bought|cover/.test(text)) return "buy";
  if (/sell short|^sld$|^s$|sell|sold|short/.test(text)) return "sell";
  return null;
}

export interface ImportResult {
  executions: Execution[];
  errors: Array<{ row: number; message: string }>;
}

/** Converts CSV rows (header row first) into executions using the chosen column mapping. */
export function rowsToExecutions(rows: string[][], mapping: ColumnMapping): ImportResult {
  const executions: Execution[] = [];
  const errors: ImportResult["errors"] = [];
  const seen = new Map<string, number>();
  const cellAt = (cells: string[], index: number) => (index >= 0 ? (cells[index] ?? "").trim() : "");

  rows.slice(1).forEach((cells, offset) => {
    const row = offset + 2;
    const executedAt = parseDateTime(cellAt(cells, mapping.date), cellAt(cells, mapping.time));
    if (!executedAt) return errors.push({ row, message: "The date or time could not be read." });
    const symbol = cellAt(cells, mapping.symbol).toUpperCase();
    if (!symbol || symbol.length > 15) return errors.push({ row, message: "The symbol is missing or too long." });
    const rawQuantity = parseNumber(cellAt(cells, mapping.quantity));
    if (!Number.isFinite(rawQuantity) || rawQuantity === 0) return errors.push({ row, message: "The quantity is not a number." });
    let side = parseSide(cellAt(cells, mapping.side));
    if (!side) {
      if (mapping.side !== -1 && cellAt(cells, mapping.side)) {
        return errors.push({ row, message: "The side is not a buy or a sell." });
      }
      side = rawQuantity < 0 ? "sell" : "buy";
    }
    const price = Math.abs(parseNumber(cellAt(cells, mapping.price)));
    if (!Number.isFinite(price)) return errors.push({ row, message: "The price is not a number." });
    const feeText = cellAt(cells, mapping.fee);
    const fee = feeText ? Math.abs(parseNumber(feeText)) : 0;
    if (!Number.isFinite(fee)) return errors.push({ row, message: "The fee is not a number." });
    const quantity = Math.abs(rawQuantity);
    const brokerId = cellAt(cells, mapping.id);
    // The same order ID can cover several partial fills, so the fill details are part of the key.
    const baseId = `${brokerId}|${executedAt}|${symbol}|${side}|${quantity}|${price}`;
    const occurrence = seen.get(baseId) ?? 0;
    seen.set(baseId, occurrence + 1);
    executions.push({ id: `${baseId}|${occurrence}`, symbol, side, quantity, price, fee, executedAt });
    return undefined;
  });
  return { executions, errors };
}

/** Adds new executions, skipping any whose ID is already saved, so importing a file twice is harmless. */
export function mergeExecutions(existing: Execution[], incoming: Execution[]): { merged: Execution[]; added: number; duplicates: number } {
  const ids = new Set(existing.map((execution) => execution.id));
  const fresh = incoming.filter((execution) => !ids.has(execution.id));
  return { merged: [...existing, ...fresh], added: fresh.length, duplicates: incoming.length - fresh.length };
}

// ---------------------------------------------------------------- Trades

function compareExecutions(a: Execution, b: Execution): number {
  return a.executedAt.localeCompare(b.executedAt) || a.id.localeCompare(b.id);
}

interface OpenTrade {
  trade: Trade;
  position: number;
  entryQuantity: number;
  entryValue: number;
  exitQuantity: number;
  exitValue: number;
}

function finish(open: OpenTrade): Trade {
  const trade = open.trade;
  trade.entryAverage = open.entryQuantity ? roundMoney(open.entryValue / open.entryQuantity) : 0;
  trade.exitAverage = open.exitQuantity ? roundMoney(open.exitValue / open.exitQuantity) : 0;
  trade.grossPnl = roundMoney(trade.grossPnl);
  trade.fees = roundMoney(trade.fees);
  trade.netPnl = roundMoney(trade.grossPnl - trade.fees);
  return trade;
}

/**
 * Groups fills into round-trip trades per symbol. Adds to a position raise the average entry;
 * fills in the other direction realize P&L against that average. A fill that flips the position
 * closes the trade and opens a new one in the other direction, with its fee split by quantity.
 */
export function buildTrades(executions: Execution[]): Trade[] {
  const trades: Trade[] = [];
  const open = new Map<string, OpenTrade>();

  for (const execution of [...executions].sort(compareExecutions)) {
    let remaining = execution.quantity;
    const signedDirection = execution.side === "buy" ? 1 : -1;
    while (remaining > EPSILON) {
      const feeShare = execution.fee * (remaining / execution.quantity);
      let current = open.get(execution.symbol);
      if (!current) {
        current = {
          trade: {
            id: execution.id,
            symbol: execution.symbol,
            direction: signedDirection > 0 ? "long" : "short",
            openedAt: execution.executedAt,
            closedAt: null,
            quantity: 0,
            entryAverage: 0,
            exitAverage: 0,
            grossPnl: 0,
            fees: 0,
            netPnl: 0,
            executionIds: [],
          },
          position: 0,
          entryQuantity: 0,
          entryValue: 0,
          exitQuantity: 0,
          exitValue: 0,
        };
        open.set(execution.symbol, current);
      }
      const trade = current.trade;
      if (!trade.executionIds.includes(execution.id)) trade.executionIds.push(execution.id);
      const tradeDirection = trade.direction === "long" ? 1 : -1;

      if (signedDirection === tradeDirection) {
        current.position += remaining * tradeDirection;
        current.entryQuantity += remaining;
        current.entryValue += remaining * execution.price;
        trade.quantity = Math.max(trade.quantity, Math.abs(current.position));
        trade.fees += feeShare;
        remaining = 0;
      } else {
        const closing = Math.min(remaining, Math.abs(current.position));
        const average = current.entryValue / current.entryQuantity;
        trade.grossPnl += (execution.price - average) * closing * tradeDirection;
        trade.fees += execution.fee * (closing / execution.quantity);
        current.exitQuantity += closing;
        current.exitValue += closing * execution.price;
        current.position -= closing * tradeDirection;
        remaining -= closing;
        if (Math.abs(current.position) < EPSILON) {
          trade.closedAt = execution.executedAt;
          trades.push(finish(current));
          open.delete(execution.symbol);
        }
      }
    }
  }
  for (const current of open.values()) trades.push(finish(current));
  return trades.sort((a, b) => (b.closedAt ?? "9999").localeCompare(a.closedAt ?? "9999") || b.openedAt.localeCompare(a.openedAt));
}

// ---------------------------------------------------------------- Daily P&L and stats

export function dayOf(dateTime: string): string {
  return dateTime.slice(0, 10);
}

export interface DaySummary {
  day: string;
  netPnl: number;
  trades: number;
  wins: number;
}

/** Realized P&L per day, counted on the day each trade closed. */
export function dailySummaries(trades: Trade[]): Map<string, DaySummary> {
  const days = new Map<string, DaySummary>();
  for (const trade of trades) {
    if (!trade.closedAt) continue;
    const day = dayOf(trade.closedAt);
    const summary = days.get(day) ?? { day, netPnl: 0, trades: 0, wins: 0 };
    summary.netPnl = roundMoney(summary.netPnl + trade.netPnl);
    summary.trades += 1;
    if (trade.netPnl > 0) summary.wins += 1;
    days.set(day, summary);
  }
  return days;
}

export interface GroupStat {
  key: string;
  trades: number;
  winRate: number;
  netPnl: number;
}

export interface TradeStats {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  averageWin: number;
  averageLoss: number;
  /** Gross wins divided by gross losses; null when there are no losing trades yet. */
  profitFactor: number | null;
  expectancy: number;
  netPnl: number;
  fees: number;
  maxDrawdown: number;
  bySetup: GroupStat[];
  bySymbol: GroupStat[];
  byHour: GroupStat[];
}

function group(trades: Trade[], keyOf: (trade: Trade) => string): GroupStat[] {
  const groups = new Map<string, Trade[]>();
  for (const trade of trades) {
    const key = keyOf(trade);
    groups.set(key, [...(groups.get(key) ?? []), trade]);
  }
  return [...groups.entries()]
    .map(([key, items]) => ({
      key,
      trades: items.length,
      winRate: items.filter((trade) => trade.netPnl > 0).length / items.length,
      netPnl: roundMoney(items.reduce((sum, trade) => sum + trade.netPnl, 0)),
    }))
    .sort((a, b) => b.netPnl - a.netPnl);
}

/** Statistics over closed trades only, because open trades have no final result yet. */
export function tradeStats(allTrades: Trade[], journal: Record<string, JournalEntry> = {}): TradeStats {
  const trades = allTrades.filter((trade) => trade.closedAt);
  const winners = trades.filter((trade) => trade.netPnl > 0);
  const losers = trades.filter((trade) => trade.netPnl < 0);
  const grossWins = winners.reduce((sum, trade) => sum + trade.netPnl, 0);
  const grossLosses = Math.abs(losers.reduce((sum, trade) => sum + trade.netPnl, 0));
  const netPnl = trades.reduce((sum, trade) => sum + trade.netPnl, 0);

  let equity = 0, peak = 0, maxDrawdown = 0;
  for (const trade of [...trades].sort((a, b) => (a.closedAt ?? "").localeCompare(b.closedAt ?? ""))) {
    equity += trade.netPnl;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }

  return {
    trades: trades.length,
    wins: winners.length,
    losses: losers.length,
    winRate: trades.length ? winners.length / trades.length : 0,
    averageWin: winners.length ? roundMoney(grossWins / winners.length) : 0,
    averageLoss: losers.length ? roundMoney(grossLosses / losers.length) : 0,
    profitFactor: grossLosses > 0 ? grossWins / grossLosses : null,
    expectancy: trades.length ? roundMoney(netPnl / trades.length) : 0,
    netPnl: roundMoney(netPnl),
    fees: roundMoney(trades.reduce((sum, trade) => sum + trade.fees, 0)),
    maxDrawdown: roundMoney(maxDrawdown),
    bySetup: group(trades, (trade) => journal[trade.id]?.setup?.trim() || "No setup tag"),
    bySymbol: group(trades, (trade) => trade.symbol),
    byHour: group(trades, (trade) => `${trade.openedAt.slice(11, 13)}:00`).sort((a, b) => a.key.localeCompare(b.key)),
  };
}

// ---------------------------------------------------------------- Risk

export interface PositionSize {
  riskDollars: number;
  riskPerShare: number;
  shares: number;
  positionValue: number;
  /** Reward divided by risk when a target is given, for example 2 for a 2R trade. */
  rewardRisk: number | null;
}

/** Shares to buy so that hitting the stop loses about riskPercent of the account. */
export function positionSize(input: {
  accountSize: number; riskPercent: number; entry: number; stop: number; target?: number;
}): PositionSize | { error: string } {
  const { accountSize, riskPercent, entry, stop, target } = input;
  if (![accountSize, riskPercent, entry, stop].every((value) => Number.isFinite(value) && value > 0)) {
    return { error: "Enter an account size, risk percent, entry and stop above zero." };
  }
  if (riskPercent > 100) return { error: "Risk percent cannot be more than 100." };
  const riskPerShare = Math.abs(entry - stop);
  if (riskPerShare < EPSILON) return { error: "The stop has to be different from the entry." };
  const riskDollars = accountSize * (riskPercent / 100);
  const shares = Math.floor(riskDollars / riskPerShare + EPSILON);
  const isLong = stop < entry;
  let rewardRisk: number | null = null;
  if (target !== undefined && Number.isFinite(target) && target > 0) {
    const reward = isLong ? target - entry : entry - target;
    rewardRisk = reward / riskPerShare;
  }
  return {
    riskDollars: roundMoney(riskDollars),
    riskPerShare: roundMoney(riskPerShare),
    shares,
    positionValue: roundMoney(shares * entry),
    rewardRisk,
  };
}

/** Today's date in the browser's time zone as "YYYY-MM-DD". */
export function localToday(now = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
