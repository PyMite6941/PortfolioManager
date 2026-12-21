import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTrades,
  dailySummaries,
  detectColumns,
  mergeExecutions,
  parseCsv,
  parseDateTime,
  parseNumber,
  parseSide,
  positionSize,
  rowsToExecutions,
  tradeStats,
  type Execution,
} from "./trading";

let counter = 0;
function fill(side: Execution["side"], quantity: number, price: number, executedAt: string, symbol = "ACME", fee = 0): Execution {
  counter += 1;
  return { id: `e${String(counter).padStart(3, "0")}`, symbol, side, quantity, price, fee, executedAt };
}

describe("CSV parsing", () => {
  it("handles quotes, escaped quotes, CRLF line endings and a byte order mark", () => {
    const rows = parseCsv('\uFEFFDate,Symbol,Note\r\n2026-12-18,ACME,"Hello, ""world"""\r\n\r\n');
    assert.deepEqual(rows, [["Date", "Symbol", "Note"], ["2026-12-18", "ACME", 'Hello, "world"']]);
  });

  it("detects common broker column names", () => {
    const mapping = detectColumns(["Trade Date", "Time", "Symbol", "Action", "Qty", "Fill Price", "Commission", "Order ID"]);
    assert.deepEqual(mapping, { date: 0, time: 1, symbol: 2, side: 3, quantity: 4, price: 5, fee: 6, id: 7 });
  });

  it("reads numbers, dates and sides in the formats brokers use", () => {
    assert.equal(parseNumber("$1,234.50"), 1234.5);
    assert.equal(parseNumber("(4.20)"), -4.2);
    assert.ok(Number.isNaN(parseNumber("abc")));
    assert.equal(parseDateTime("12/18/2026 09:31:05 AM"), "2026-12-18T09:31:05");
    assert.equal(parseDateTime("12/18/2026", "3:05 PM"), "2026-12-18T15:05:00");
    assert.equal(parseDateTime("2026-12-18T14:30:00.123Z"), "2026-12-18T14:30:00");
    assert.equal(parseDateTime("2026-13-01"), null);
    assert.equal(parseSide("Buy to Cover"), "buy");
    assert.equal(parseSide("Sell Short"), "sell");
    assert.equal(parseSide("BOT"), "buy");
    assert.equal(parseSide("SLD"), "sell");
    assert.equal(parseSide("Market"), null);
  });

  it("turns rows into executions, reports bad rows and gives repeat fills distinct IDs", () => {
    const rows = parseCsv([
      "Date,Symbol,Side,Quantity,Price,Fees",
      "2026-12-18 09:30:00,acme,Buy,100,10.00,1.00",
      "2026-12-18 09:30:00,acme,Buy,100,10.00,1.00",
      "2026-12-18 09:45:00,ACME,Sell,200,10.50,2.00",
      "not a date,ACME,Buy,1,1,0",
    ].join("\n"));
    const result = rowsToExecutions(rows, detectColumns(rows[0]));
    assert.equal(result.executions.length, 3);
    assert.equal(result.executions[0].symbol, "ACME");
    assert.notEqual(result.executions[0].id, result.executions[1].id);
    assert.deepEqual(result.errors, [{ row: 5, message: "The date or time could not be read." }]);
  });

  it("uses a negative quantity as a sell when there is no side column", () => {
    const rows = parseCsv("Date,Symbol,Qty,Price\n2026-12-18 10:00:00,ACME,-5,20");
    const result = rowsToExecutions(rows, detectColumns(rows[0]));
    assert.equal(result.executions[0].side, "sell");
    assert.equal(result.executions[0].quantity, 5);
  });

  it("skips executions that were already imported", () => {
    const rows = parseCsv("Date,Symbol,Side,Qty,Price\n2026-12-18 10:00:00,ACME,Buy,5,20");
    const first = rowsToExecutions(rows, detectColumns(rows[0])).executions;
    const again = rowsToExecutions(rows, detectColumns(rows[0])).executions;
    const result = mergeExecutions(first, again);
    assert.equal(result.added, 0);
    assert.equal(result.duplicates, 1);
    assert.equal(result.merged.length, 1);
  });
});

describe("trade building", () => {
  it("pairs a scaled-in long trade and nets fees", () => {
    const trades = buildTrades([
      fill("buy", 100, 10, "2026-12-18T09:30:00", "ACME", 1),
      fill("buy", 100, 11, "2026-12-18T09:35:00", "ACME", 1),
      fill("sell", 200, 12, "2026-12-18T10:00:00", "ACME", 2),
    ]);
    assert.equal(trades.length, 1);
    const [trade] = trades;
    assert.equal(trade.direction, "long");
    assert.equal(trade.quantity, 200);
    assert.equal(trade.entryAverage, 10.5);
    assert.equal(trade.exitAverage, 12);
    assert.equal(trade.grossPnl, 300);
    assert.equal(trade.fees, 4);
    assert.equal(trade.netPnl, 296);
    assert.equal(trade.closedAt, "2026-12-18T10:00:00");
  });

  it("handles a short trade closed with partial fills", () => {
    const [trade] = buildTrades([
      fill("sell", 50, 20, "2026-12-18T09:31:00", "SHRT"),
      fill("buy", 20, 19, "2026-12-18T09:40:00", "SHRT"),
      fill("buy", 30, 21, "2026-12-18T09:50:00", "SHRT"),
    ]);
    assert.equal(trade.direction, "short");
    assert.equal(trade.grossPnl, 20 - 30);
    assert.equal(trade.closedAt, "2026-12-18T09:50:00");
  });

  it("splits a fill that flips the position into a closed trade and a new open trade", () => {
    const trades = buildTrades([
      fill("buy", 100, 10, "2026-12-18T09:30:00", "FLIP", 0),
      fill("sell", 150, 11, "2026-12-18T09:40:00", "FLIP", 3),
    ]);
    assert.equal(trades.length, 2);
    const open = trades.find((trade) => !trade.closedAt);
    const closed = trades.find((trade) => trade.closedAt);
    assert.ok(open && closed);
    assert.equal(closed.grossPnl, 100);
    assert.equal(closed.fees, 2);
    assert.equal(open.direction, "short");
    assert.equal(open.quantity, 50);
    assert.equal(open.fees, 1);
  });

  it("keeps symbols separate and avoids floating point noise", () => {
    const trades = buildTrades([
      fill("buy", 3, 0.1, "2026-12-18T09:30:00", "AAA"),
      fill("buy", 1, 5, "2026-12-18T09:30:00", "BBB"),
      fill("sell", 3, 0.2, "2026-12-18T09:31:00", "AAA"),
    ]);
    const aaa = trades.find((trade) => trade.symbol === "AAA");
    assert.equal(aaa?.grossPnl, 0.3);
    assert.equal(trades.find((trade) => trade.symbol === "BBB")?.closedAt, null);
  });
});

describe("daily P&L and statistics", () => {
  const trades = buildTrades([
    fill("buy", 10, 100, "2026-12-17T09:30:00", "WIN"),
    fill("sell", 10, 110, "2026-12-17T10:00:00", "WIN"),
    fill("buy", 10, 100, "2026-12-18T09:30:00", "LOSS"),
    fill("sell", 10, 95, "2026-12-18T11:00:00", "LOSS"),
    fill("buy", 10, 50, "2026-12-18T13:00:00", "WIN"),
    fill("sell", 10, 52, "2026-12-18T13:30:00", "WIN"),
  ]);

  it("sums realized P&L by the day each trade closed", () => {
    const days = dailySummaries(trades);
    assert.deepEqual(days.get("2026-12-17"), { day: "2026-12-17", netPnl: 100, trades: 1, wins: 1 });
    assert.deepEqual(days.get("2026-12-18"), { day: "2026-12-18", netPnl: -30, trades: 2, wins: 1 });
  });

  it("computes win rate, profit factor, expectancy and drawdown", () => {
    const stats = tradeStats(trades);
    assert.equal(stats.trades, 3);
    assert.equal(stats.winRate, 2 / 3);
    assert.equal(stats.averageWin, 60);
    assert.equal(stats.averageLoss, 50);
    assert.equal(stats.profitFactor, 120 / 50);
    assert.equal(stats.expectancy, round(70 / 3));
    assert.equal(stats.maxDrawdown, 50);
    assert.equal(stats.bySymbol[0].key, "WIN");
  });

  it("groups by setup tag from the journal", () => {
    const journal = Object.fromEntries(trades.map((trade) => [trade.id, { setup: trade.symbol === "WIN" ? "Breakout" : "Pullback" }]));
    const stats = tradeStats(trades, journal);
    assert.deepEqual(stats.bySetup.map((item) => item.key), ["Breakout", "Pullback"]);
  });
});

describe("position sizing", () => {
  it("sizes a long trade from account risk", () => {
    const result = positionSize({ accountSize: 50_000, riskPercent: 1, entry: 25, stop: 24.5, target: 26.5 });
    assert.ok(!("error" in result));
    assert.equal(result.riskDollars, 500);
    assert.equal(result.shares, 1000);
    assert.equal(result.positionValue, 25_000);
    assert.equal(result.rewardRisk, 3);
  });

  it("sizes a short trade and rejects a stop equal to the entry", () => {
    const short = positionSize({ accountSize: 10_000, riskPercent: 2, entry: 40, stop: 41 });
    assert.ok(!("error" in short));
    assert.equal(short.shares, 200);
    assert.ok("error" in positionSize({ accountSize: 10_000, riskPercent: 1, entry: 40, stop: 40 }));
  });
});

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
