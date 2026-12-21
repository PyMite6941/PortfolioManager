import { useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, NotebookPen, TriangleAlert, Upload, X } from "lucide-react";
import {
  COLUMN_FIELDS,
  dailySummaries,
  dayOf,
  detectColumns,
  localToday,
  mergeExecutions,
  parseCsv,
  positionSize,
  rowsToExecutions,
  tradeStats,
  type ColumnMapping,
  type Execution,
  type JournalEntry,
  type RiskSettings,
  type Trade,
} from "./trading";

type Save = (patch: { executions?: Execution[]; journal?: Record<string, JournalEntry>; settings?: RiskSettings }) => Promise<boolean>;

function money(value: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
}

function signedMoney(value: number, currency: string): string {
  return `${value > 0 ? "+" : ""}${money(value, currency)}`;
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function shortDateTime(value: string | null): string {
  if (!value) return "Open";
  return `${value.slice(5, 10).replace("-", "/")} ${value.slice(11, 16)}`;
}

function PageTitle({ kicker, title, detail, action }: { kicker: string; title: string; detail: string; action?: React.ReactNode }) {
  return (
    <section className="welcome-row">
      <div><span className="eyebrow dark-eyebrow"><span className="status-dot" /> {kicker}</span><h1>{title}<span className="period">.</span></h1><p>{detail}</p></div>
      {action}
    </section>
  );
}

// ---------------------------------------------------------------- Daily loss limit

/** Shows a warning once today's realized losses reach 75% of the daily loss limit, and a stronger one at 100%. */
export function LossLimitBanner({ trades, settings, currency }: { trades: Trade[]; settings: RiskSettings; currency: string }) {
  if (settings.dailyLossLimit <= 0) return null;
  const today = dailySummaries(trades).get(localToday());
  if (!today || today.netPnl >= 0) return null;
  const used = -today.netPnl / settings.dailyLossLimit;
  if (used < 0.75) return null;
  const hit = used >= 1;
  return (
    <div className={`loss-banner${hit ? " loss-banner-hit" : ""}`} role="alert">
      <TriangleAlert size={17} />
      <span>
        <strong>{hit ? "Daily loss limit reached." : "Close to your daily loss limit."}</strong>{" "}
        Today's realized P&L is {signedMoney(today.netPnl, currency)} against a limit of {money(settings.dailyLossLimit, currency)}.
        {hit ? " Your rule says to stop trading for today." : ""}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- Trades and journal

export function TradesPage({ trades, executions, journal, currency, saving, onSave }: {
  trades: Trade[]; executions: Execution[]; journal: Record<string, JournalEntry>; currency: string; saving: boolean; onSave: Save;
}) {
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState<Trade | null>(null);
  const [query, setQuery] = useState("");
  const filtered = trades.filter((trade) => `${trade.symbol} ${journal[trade.id]?.setup ?? ""}`.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="content-wrap">
      <PageTitle
        kicker="YOUR TRADE JOURNAL"
        title="Trades"
        detail="Every round trip from your broker's fills, with your notes."
        action={<button className="primary-button add-button" onClick={() => setImporting(true)}><Upload size={16} /> Import CSV</button>}
      />
      <section className="holdings-toolbar">
        <div className="holdings-total"><span>Closed trades</span><strong>{trades.filter((trade) => trade.closedAt).length}</strong></div>
        <label className="search-field"><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by symbol or setup" aria-label="Search trades" /></label>
      </section>
      <section className="panel table-panel">
        {trades.length ? (
          <div className="table-scroll"><table>
            <thead><tr><th>CLOSED</th><th>SYMBOL</th><th>SIDE</th><th>SIZE</th><th>ENTRY</th><th>EXIT</th><th>NET P&L</th><th>SETUP</th><th><span className="sr-only">Journal</span></th></tr></thead>
            <tbody>
              {filtered.map((trade) => (
                <tr key={trade.id} onDoubleClick={() => setEditing(trade)}>
                  <td>{shortDateTime(trade.closedAt)}</td>
                  <td><strong className="trade-symbol">{trade.symbol}</strong></td>
                  <td><span className="type-chip">{trade.direction === "long" ? "Long" : "Short"}</span></td>
                  <td>{trade.quantity.toLocaleString()}</td>
                  <td>{money(trade.entryAverage, currency)}</td>
                  <td>{trade.closedAt ? money(trade.exitAverage, currency) : "—"}</td>
                  <td>{trade.closedAt ? <span className={`table-return ${trade.netPnl >= 0 ? "positive-pill" : "negative-pill"}`}>{signedMoney(trade.netPnl, currency)}</span> : "—"}</td>
                  <td>{journal[trade.id]?.setup ?? ""}</td>
                  <td><button className="icon-button" onClick={() => setEditing(trade)} aria-label={`Journal for ${trade.symbol}`} title="Journal"><NotebookPen size={15} /></button></td>
                </tr>
              ))}
              {!filtered.length && <tr><td colSpan={9} className="no-results">No trades match “{query}”.</td></tr>}
            </tbody>
          </table></div>
        ) : (
          <div className="empty-state"><div className="empty-icon"><Upload size={19} /></div><strong>Import your first trades</strong><span>Download your trade history as a CSV from your broker's website, then import it here. The file is read on this device and saved only inside your encrypted vault.</span><button className="text-link" onClick={() => setImporting(true)}>Import CSV <ArrowRight size={14} /></button></div>
        )}
      </section>
      <div className="holdings-footnote">P&L is realized and includes fees. Trades are grouped from your fills, so importing the same file twice changes nothing.</div>
      {importing && (
        <ImportDialog
          existing={executions}
          onClose={() => setImporting(false)}
          onImport={async (merged) => { if (await onSave({ executions: merged })) setImporting(false); }}
        />
      )}
      {editing && (
        <JournalDialog
          trade={editing}
          entry={journal[editing.id] ?? {}}
          currency={currency}
          onClose={() => setEditing(null)}
          onSave={async (entry) => { if (await onSave({ journal: { ...journal, [editing.id]: entry } })) setEditing(null); }}
        />
      )}
      {saving && <div className="save-indicator"><span className="loader" /> Saving encrypted vault…</div>}
    </div>
  );
}

function ImportDialog({ existing, onClose, onImport }: {
  existing: Execution[]; onClose: () => void; onImport: (merged: Execution[]) => Promise<void>;
}) {
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [fileError, setFileError] = useState("");
  const [busy, setBusy] = useState(false);
  const result = useMemo(() => (rows.length && mapping ? rowsToExecutions(rows, mapping) : null), [rows, mapping]);
  const merge = useMemo(() => (result ? mergeExecutions(existing, result.executions) : null), [existing, result]);
  const missing = mapping ? COLUMN_FIELDS.filter((item) => item.required && mapping[item.field] === -1) : [];

  async function readFile(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    setFileError("");
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 5_000_000) {
      setFileError("That file is larger than 5 MB. Export a shorter date range and try again.");
      return;
    }
    const parsed = parseCsv(await file.text());
    if (parsed.length < 2) {
      setFileError("The file needs a header row and at least one trade.");
      return;
    }
    setRows(parsed);
    setMapping(detectColumns(parsed[0]));
  }

  async function submit(): Promise<void> {
    if (!merge || !merge.added) return;
    setBusy(true);
    await onImport(merge.merged);
    setBusy(false);
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="holding-dialog wide-dialog" role="dialog" aria-modal="true" aria-labelledby="import-title">
        <header className="dialog-heading"><div><span className="auth-kicker">IMPORT</span><h2 id="import-title">Import trades from a CSV</h2></div><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={19} /></button></header>
        <p className="dialog-intro">Export your fills or trade history from your broker as a CSV. Each row should be one fill. The file never leaves this device unencrypted.</p>
        {fileError && <div className="form-error" role="alert">{fileError}</div>}
        <div className="holding-form">
          <div><label htmlFor="csv-file">CSV file</label><input id="csv-file" type="file" accept=".csv,text/csv" onChange={readFile} /></div>
          {mapping && (
            <>
              <div className="mapping-grid">
                {COLUMN_FIELDS.map((item) => (
                  <div key={item.field}>
                    <label htmlFor={`map-${item.field}`}>{item.label}{item.required ? "" : " (optional)"}</label>
                    <select id={`map-${item.field}`} value={mapping[item.field]} onChange={(event) => setMapping({ ...mapping, [item.field]: Number(event.target.value) })}>
                      <option value={-1}>Not in this file</option>
                      {rows[0].map((header, index) => <option key={index} value={index}>{header || `Column ${index + 1}`}</option>)}
                    </select>
                  </div>
                ))}
              </div>
              {missing.length > 0 && <div className="form-error" role="alert">Choose a column for: {missing.map((item) => item.label).join(", ")}.</div>}
              {result && missing.length === 0 && (
                <div className="import-summary">
                  <strong>{merge?.added ?? 0} new fills ready to import</strong>
                  <span>{merge?.duplicates ?? 0} already imported · {result.errors.length} rows could not be read</span>
                  {result.errors.slice(0, 5).map((error) => <span key={error.row} className="negative">Row {error.row}: {error.message}</span>)}
                  {result.executions.slice(0, 3).map((execution) => (
                    <span key={execution.id} className="import-preview">{execution.executedAt.replace("T", " ")} · {execution.side.toUpperCase()} {execution.quantity} {execution.symbol} @ {execution.price}{execution.fee ? ` · fee ${execution.fee}` : ""}</span>
                  ))}
                </div>
              )}
            </>
          )}
          <div className="dialog-actions">
            <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
            <button className="primary-button" disabled={busy || !merge?.added || missing.length > 0} onClick={submit}>{busy ? <span className="loader loader-light" /> : <>Import {merge?.added ?? 0} fills <ArrowRight size={15} /></>}</button>
          </div>
        </div>
      </section>
    </div>
  );
}

const SETUP_SUGGESTIONS = ["Breakout", "Pullback", "Gap and go", "Reversal", "Opening range", "VWAP bounce", "Momentum", "News"];
const MISTAKE_SUGGESTIONS = ["None", "Chased entry", "Moved stop", "Too big", "Held too long", "Cut winner early", "Broke a rule", "Revenge trade"];

function JournalDialog({ trade, entry, currency, onClose, onSave }: {
  trade: Trade; entry: JournalEntry; currency: string; onClose: () => void; onSave: (entry: JournalEntry) => Promise<void>;
}) {
  const [setup, setSetup] = useState(entry.setup ?? "");
  const [mistake, setMistake] = useState(entry.mistake ?? "");
  const [notes, setNotes] = useState(entry.notes ?? "");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    const next: JournalEntry = {};
    if (setup.trim()) next.setup = setup.trim().slice(0, 60);
    if (mistake.trim()) next.mistake = mistake.trim().slice(0, 60);
    if (notes.trim()) next.notes = notes.trim().slice(0, 4000);
    await onSave(next);
    setBusy(false);
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="holding-dialog" role="dialog" aria-modal="true" aria-labelledby="journal-title">
        <header className="dialog-heading"><div><span className="auth-kicker">JOURNAL</span><h2 id="journal-title">{trade.symbol} {trade.direction}, {shortDateTime(trade.openedAt)}</h2></div><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={19} /></button></header>
        <p className="dialog-intro">{trade.quantity.toLocaleString()} shares, entry {money(trade.entryAverage, currency)}{trade.closedAt ? `, exit ${money(trade.exitAverage, currency)}, net ${signedMoney(trade.netPnl, currency)}` : ", still open"}.</p>
        <form className="holding-form" onSubmit={submit}>
          <div className="form-grid">
            <div><label htmlFor="journal-setup">Setup</label><input id="journal-setup" list="setup-options" maxLength={60} value={setup} onChange={(event) => setSetup(event.target.value)} placeholder="e.g. Breakout" /></div>
            <div><label htmlFor="journal-mistake">Mistake</label><input id="journal-mistake" list="mistake-options" maxLength={60} value={mistake} onChange={(event) => setMistake(event.target.value)} placeholder="e.g. None" /></div>
          </div>
          <datalist id="setup-options">{SETUP_SUGGESTIONS.map((item) => <option key={item} value={item} />)}</datalist>
          <datalist id="mistake-options">{MISTAKE_SUGGESTIONS.map((item) => <option key={item} value={item} />)}</datalist>
          <div><label htmlFor="journal-notes">Notes</label><textarea id="journal-notes" rows={5} maxLength={4000} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Why did you take it? What would you do differently?" /></div>
          <div className="dialog-actions"><button type="button" className="secondary-button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={busy}>{busy ? <span className="loader loader-light" /> : <>Save notes <ArrowRight size={15} /></>}</button></div>
        </form>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- Calendar

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function CalendarPage({ trades, currency }: { trades: Trade[]; currency: string }) {
  const days = useMemo(() => dailySummaries(trades), [trades]);
  const latest = trades.find((trade) => trade.closedAt)?.closedAt;
  const start = latest ? dayOf(latest) : localToday();
  const [month, setMonth] = useState(() => ({ year: Number(start.slice(0, 4)), month: Number(start.slice(5, 7)) }));

  const label = new Date(month.year, month.month - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const firstWeekday = new Date(month.year, month.month - 1, 1).getDay();
  const daysInMonth = new Date(month.year, month.month, 0).getDate();
  const prefix = `${month.year}-${String(month.month).padStart(2, "0")}`;
  const cells = [...Array(firstWeekday).fill(null), ...Array.from({ length: daysInMonth }, (_, index) => index + 1)];
  const monthDays = [...days.values()].filter((day) => day.day.startsWith(prefix));
  const monthTotal = monthDays.reduce((sum, day) => sum + day.netPnl, 0);
  const greenDays = monthDays.filter((day) => day.netPnl > 0).length;

  function shift(by: number): void {
    const date = new Date(month.year, month.month - 1 + by, 1);
    setMonth({ year: date.getFullYear(), month: date.getMonth() + 1 });
  }

  return (
    <div className="content-wrap">
      <PageTitle kicker="DAILY RESULTS" title="Calendar" detail="Realized P&L after fees, on the day each trade closed." />
      <section className="panel calendar-panel">
        <div className="panel-heading">
          <div><h2>{label}</h2><p><span className={monthTotal >= 0 ? "positive" : "negative"}>{signedMoney(monthTotal, currency)}</span> · {greenDays} green of {monthDays.length} trading days</p></div>
          <div className="calendar-nav"><button className="subtle-icon-button" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft size={16} /></button><button className="subtle-icon-button" onClick={() => shift(1)} aria-label="Next month"><ChevronRight size={16} /></button></div>
        </div>
        <div className="calendar-grid">
          {WEEKDAYS.map((weekday) => <div key={weekday} className="calendar-weekday">{weekday}</div>)}
          {cells.map((dayNumber, index) => {
            if (dayNumber === null) return <div key={`blank-${index}`} className="calendar-cell calendar-blank" />;
            const summary = days.get(`${prefix}-${String(dayNumber).padStart(2, "0")}`);
            const tone = !summary ? "" : summary.netPnl > 0 ? " calendar-green" : summary.netPnl < 0 ? " calendar-red" : " calendar-flat";
            return (
              <div key={dayNumber} className={`calendar-cell${tone}`}>
                <span className="calendar-day">{dayNumber}</span>
                {summary && <><strong>{signedMoney(summary.netPnl, currency)}</strong><span>{summary.trades} {summary.trades === 1 ? "trade" : "trades"}</span></>}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- Stats

export function StatsPage({ trades, journal, currency }: { trades: Trade[]; journal: Record<string, JournalEntry>; currency: string }) {
  const stats = useMemo(() => tradeStats(trades, journal), [trades, journal]);
  const cards: Array<{ label: string; value: string; tone?: "positive" | "negative" }> = [
    { label: "Net P&L", value: signedMoney(stats.netPnl, currency), tone: stats.netPnl >= 0 ? "positive" : "negative" },
    { label: "Win rate", value: stats.trades ? percent(stats.winRate) : "—" },
    { label: "Profit factor", value: stats.profitFactor === null ? "—" : stats.profitFactor.toFixed(2) },
    { label: "Expectancy per trade", value: signedMoney(stats.expectancy, currency) },
    { label: "Average win", value: money(stats.averageWin, currency) },
    { label: "Average loss", value: money(stats.averageLoss, currency) },
    { label: "Max drawdown", value: money(stats.maxDrawdown, currency) },
    { label: "Fees paid", value: money(stats.fees, currency) },
  ];

  return (
    <div className="content-wrap">
      <PageTitle kicker="WHAT WORKS" title="Stats" detail={`Based on ${stats.trades} closed trades (${stats.wins} wins, ${stats.losses} losses).`} />
      <section className="stat-grid">
        {cards.map((card) => <article key={card.label} className="summary-card stat-card"><div className="summary-top"><span>{card.label}</span></div><strong className={`metric-value ${card.tone ?? ""}`}>{card.value}</strong></article>)}
      </section>
      <section className="overview-grid">
        <GroupTable title="By setup" detail="Tag trades in the journal to fill this in" rows={stats.bySetup} currency={currency} />
        <GroupTable title="By symbol" detail="Which tickers pay you" rows={stats.bySymbol} currency={currency} />
        <GroupTable title="By hour of entry" detail="When your trades work best" rows={stats.byHour} currency={currency} />
      </section>
    </div>
  );
}

function GroupTable({ title, detail, rows, currency }: { title: string; detail: string; rows: ReturnType<typeof tradeStats>["bySetup"]; currency: string }) {
  return (
    <article className="panel group-panel">
      <div className="panel-heading"><div><h2>{title}</h2><p>{detail}</p></div></div>
      {rows.length ? (
        <div className="table-scroll"><table><thead><tr><th>{title.replace("By ", "").toUpperCase()}</th><th>TRADES</th><th>WIN RATE</th><th>NET P&L</th></tr></thead><tbody>
          {rows.map((row) => <tr key={row.key}><td>{row.key}</td><td>{row.trades}</td><td>{percent(row.winRate)}</td><td className={row.netPnl >= 0 ? "positive" : "negative"}>{signedMoney(row.netPnl, currency)}</td></tr>)}
        </tbody></table></div>
      ) : <p className="group-empty">No closed trades yet.</p>}
    </article>
  );
}

// ---------------------------------------------------------------- Risk

export function RiskPage({ settings, currency, saving, onSave }: { settings: RiskSettings; currency: string; saving: boolean; onSave: Save }) {
  const [accountSize, setAccountSize] = useState(settings.accountSize ? String(settings.accountSize) : "");
  const [riskPercent, setRiskPercent] = useState(String(settings.riskPercent));
  const [dailyLossLimit, setDailyLossLimit] = useState(settings.dailyLossLimit ? String(settings.dailyLossLimit) : "");
  const [entry, setEntry] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const size = entry && stop
    ? positionSize({ accountSize: Number(accountSize), riskPercent: Number(riskPercent), entry: Number(entry), stop: Number(stop), target: target ? Number(target) : undefined })
    : null;

  async function saveSettings(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setMessage("");
    setError("");
    const values = [accountSize || "0", riskPercent, dailyLossLimit || "0"].map(Number);
    if (values.some((value) => !Number.isFinite(value) || value < 0) || values[1] > 100) {
      setError("Use numbers of zero or more, with risk percent at most 100.");
      return;
    }
    if (await onSave({ settings: { accountSize: values[0], riskPercent: values[1], dailyLossLimit: values[2] } })) {
      setMessage("Saved. The daily loss warning uses these numbers.");
    }
  }

  return (
    <div className="content-wrap">
      <PageTitle kicker="BEFORE EVERY TRADE" title="Risk" detail="Size each trade so a stop-out costs only what you planned." />
      <section className="overview-grid">
        <article className="panel risk-panel">
          <div className="panel-heading"><div><h2>Position size calculator</h2><p>Uses your account size and risk percent below</p></div></div>
          <div className="holding-form risk-form">
            <div className="form-grid three-fields">
              <div><label htmlFor="calc-entry">Entry ({currency})</label><input id="calc-entry" type="number" step="any" min="0" value={entry} onChange={(event) => setEntry(event.target.value)} placeholder="25.00" /></div>
              <div><label htmlFor="calc-stop">Stop ({currency})</label><input id="calc-stop" type="number" step="any" min="0" value={stop} onChange={(event) => setStop(event.target.value)} placeholder="24.50" /></div>
              <div><label htmlFor="calc-target">Target, optional</label><input id="calc-target" type="number" step="any" min="0" value={target} onChange={(event) => setTarget(event.target.value)} placeholder="26.50" /></div>
            </div>
            {size && "error" in size && <div className="form-error" role="alert">{size.error}</div>}
            {size && !("error" in size) && (
              <div className="size-result">
                <div><span>Shares</span><strong>{size.shares.toLocaleString()}</strong></div>
                <div><span>Dollar risk</span><strong>{money(size.riskDollars, currency)}</strong></div>
                <div><span>Position value</span><strong>{money(size.positionValue, currency)}</strong></div>
                <div><span>Reward to risk</span><strong>{size.rewardRisk === null ? "—" : `${size.rewardRisk.toFixed(2)}R`}</strong></div>
              </div>
            )}
            {size && !("error" in size) && Number(accountSize) > 0 && size.positionValue > Number(accountSize) && (
              <div className="warning-note"><TriangleAlert size={15} /><span>This position is bigger than the account and would need margin.</span></div>
            )}
          </div>
        </article>
        <article className="panel risk-panel">
          <div className="panel-heading"><div><h2>Your risk rules</h2><p>Saved in your encrypted vault</p></div></div>
          {error && <div className="form-error" role="alert">{error}</div>}
          {message && <div className="form-success" role="status">{message}</div>}
          <form className="holding-form risk-form" onSubmit={saveSettings}>
            <div className="form-grid">
              <div><label htmlFor="risk-account">Account size ({currency})</label><input id="risk-account" type="number" step="any" min="0" value={accountSize} onChange={(event) => setAccountSize(event.target.value)} placeholder="25000" /></div>
              <div><label htmlFor="risk-percent">Risk per trade (%)</label><input id="risk-percent" type="number" step="any" min="0" max="100" value={riskPercent} onChange={(event) => setRiskPercent(event.target.value)} placeholder="1" /></div>
            </div>
            <div><label htmlFor="risk-limit">Daily loss limit ({currency}), 0 to turn off</label><input id="risk-limit" type="number" step="any" min="0" value={dailyLossLimit} onChange={(event) => setDailyLossLimit(event.target.value)} placeholder="500" /></div>
            <div className="dialog-actions"><button className="primary-button" disabled={saving}>{saving ? <span className="loader loader-light" /> : <>Save rules <ArrowRight size={15} /></>}</button></div>
          </form>
        </article>
      </section>
    </div>
  );
}
