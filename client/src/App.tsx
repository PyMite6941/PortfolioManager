import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  BriefcaseBusiness,
  Calculator,
  CalendarDays,
  ChartColumn,
  ChartNoAxesCombined,
  CircleHelp,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Landmark,
  ListChecks,
  LockKeyhole,
  LogOut,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  WalletCards,
  X,
} from "lucide-react";
import { api } from "./api";
import { decryptVault, deriveVaultKey, encryptVault } from "./crypto";
import { CalendarPage, LossLimitBanner, RiskPage, StatsPage, TradesPage } from "./TradingPages";
import { buildTrades, DEFAULT_RISK_SETTINGS } from "./trading";
import type { Holding, HoldingType, User, VaultData, VaultResponse } from "./types";

type View = "Overview" | "Trades" | "Calendar" | "Stats" | "Risk" | "Holdings" | "Security";

const TYPES: HoldingType[] = ["Stock", "ETF", "Crypto", "Bond", "Cash", "Other"];
const COLORS = ["#214c40", "#8ba69a", "#c2d881", "#e7ba75", "#8f9ab6", "#d18c77"];
const EMPTY_VAULT: VaultData = {
  version: 2,
  currency: "USD",
  holdings: [],
  executions: [],
  journal: {},
  settings: DEFAULT_RISK_SETTINGS,
};

function money(value: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
}

function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("");
}

function explain(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [vaultResponse, setVaultResponse] = useState<VaultResponse | null>(null);
  const [vaultKey, setVaultKey] = useState<CryptoKey | null>(null);
  const [vault, setVault] = useState<VaultData>(EMPTY_VAULT);
  const [view, setView] = useState<View>("Overview");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const trades = useMemo(() => buildTrades(vault.executions), [vault.executions]);

  useEffect(() => {
    api.me()
      .then(async (currentUser) => {
        if (!currentUser) return;
        const response = await api.getVault();
        setVaultResponse(response);
        setUser(currentUser);
      })
      .catch((cause: unknown) => {
        if (typeof cause === "object" && cause !== null && "status" in cause && cause.status === 401) return;
        setError(explain(cause));
      })
      .finally(() => setLoading(false));
  }, []);

  async function onAuthenticated(authenticatedUser: User): Promise<void> {
    setError("");
    try {
      setVaultResponse(await api.getVault());
      setUser(authenticatedUser);
    } catch (cause) {
      setUser(null);
      setError(explain(cause));
    }
  }

  async function save(nextVault: VaultData, key = vaultKey): Promise<boolean> {
    if (!key || !vaultResponse || saving) return false;
    setSaving(true);
    setError("");
    try {
      const encrypted = await encryptVault(key, nextVault);
      const saved = await api.saveVault(encrypted.iv, encrypted.ciphertext, vaultResponse.revision);
      setVault(nextVault);
      setVaultResponse({ ...vaultResponse, encrypted, revision: saved.revision, updatedAt: saved.updatedAt });
      return true;
    } catch (cause) {
      setError(explain(cause));
      if (typeof cause === "object" && cause !== null && "status" in cause && cause.status === 401) {
        setVaultKey(null);
        setVault(EMPTY_VAULT);
        setVaultResponse(null);
        setUser(null);
      }
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function unlock(passphrase: string, confirmation: string): Promise<void> {
    if (!vaultResponse || !user) return;
    setError("");
    if (passphrase.length < 14 || passphrase.length > 128) {
      setError("Use a vault passphrase between 14 and 128 characters.");
      return;
    }
    if (vaultResponse.revision === 0 && passphrase !== confirmation) {
      setError("The passphrases do not match.");
      return;
    }
    try {
      const key = await deriveVaultKey(passphrase, vaultResponse.vaultSalt);
      if (vaultResponse.encrypted) {
        const decrypted = await decryptVault(key, vaultResponse.encrypted);
        setVault(decrypted);
        setVaultKey(key);
      } else {
        const saved = await save(EMPTY_VAULT, key);
        if (saved) setVaultKey(key);
      }
    } catch {
      setError("Could not unlock this vault. Check the passphrase and try again.");
    }
  }

  async function changePassphrase(nextPassphrase: string): Promise<boolean> {
    if (!vaultResponse) return false;
    try {
      const key = await deriveVaultKey(nextPassphrase, vaultResponse.vaultSalt);
      const saved = await save(vault, key);
      if (saved) setVaultKey(key);
      return saved;
    } catch (cause) {
      setError(explain(cause));
      return false;
    }
  }

  async function signOut(): Promise<void> {
    try {
      await api.logout();
    } catch (cause) {
      if (!(typeof cause === "object" && cause !== null && "status" in cause && cause.status === 401)) {
        setError(explain(cause));
        return;
      }
    }
    setVaultKey(null);
    setVault(EMPTY_VAULT);
    setVaultResponse(null);
    setUser(null);
    setView("Overview");
    setError("");
  }

  if (loading) {
    return <main className="loading-screen"><div className="brand-mark">P</div><span className="loader" />Opening your private workspace…</main>;
  }

  if (!user) {
    return <AuthScreen onAuthenticated={onAuthenticated} error={error} setError={setError} />;
  }

  if (!vaultKey || !vaultResponse) {
    return (
      <UnlockScreen
        email={user.email}
        isNew={vaultResponse?.revision === 0}
        error={error}
        onUnlock={unlock}
        onSignOut={signOut}
      />
    );
  }

  const total = vault.holdings.reduce((sum, holding) => sum + holding.quantity * holding.currentPrice, 0);
  const invested = vault.holdings.reduce((sum, holding) => sum + holding.quantity * holding.averageCost, 0);
  const gain = total - invested;
  const gainPercent = invested > 0 ? (gain / invested) * 100 : 0;

  async function updateHoldings(holdings: Holding[]): Promise<boolean> {
    return save({ ...vault, holdings });
  }

  async function updateVault(patch: Partial<Pick<VaultData, "executions" | "journal" | "settings">>): Promise<boolean> {
    return save({ ...vault, ...patch });
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#" aria-label="PortfolioManager home">
          <span className="brand-mark">P</span><span className="brand-name">folio<span>manager</span></span>
        </a>
        <div className="workspace-label">WORKSPACE</div>
        <nav className="side-nav" aria-label="Main navigation">
          <NavButton label="Overview" active={view === "Overview"} onClick={() => setView("Overview")} icon={<ChartNoAxesCombined size={18} />} />
          <NavButton label="Trades" active={view === "Trades"} onClick={() => setView("Trades")} icon={<ListChecks size={18} />} count={trades.filter((trade) => trade.closedAt).length} />
          <NavButton label="Calendar" active={view === "Calendar"} onClick={() => setView("Calendar")} icon={<CalendarDays size={18} />} />
          <NavButton label="Stats" active={view === "Stats"} onClick={() => setView("Stats")} icon={<ChartColumn size={18} />} />
          <NavButton label="Risk" active={view === "Risk"} onClick={() => setView("Risk")} icon={<Calculator size={18} />} />
          <NavButton label="Holdings" active={view === "Holdings"} onClick={() => setView("Holdings")} icon={<BriefcaseBusiness size={18} />} count={vault.holdings.length} />
          <NavButton label="Security" active={view === "Security"} onClick={() => setView("Security")} icon={<ShieldCheck size={18} />} />
        </nav>
        <div className="sidebar-bottom">
          <div className="privacy-card">
            <div className="privacy-icon"><LockKeyhole size={16} /></div>
            <div><strong>Private by design</strong><span>Your portfolio is encrypted</span></div>
            <BadgeCheck size={15} className="verified-icon" />
          </div>
          <div className="profile-row">
            <div className="avatar">{initials(user.email)}</div>
            <div className="profile-info"><strong>{user.email.split("@")[0]}</strong><span>Personal account</span></div>
            <button className="icon-button profile-logout" onClick={signOut} aria-label="Sign out" title="Sign out"><LogOut size={17} /></button>
          </div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumbs"><span>Workspace</span><span className="crumb-slash">/</span><strong>{view}</strong></div>
          <div className="topbar-actions">
            <span className="encrypted-status"><span className="status-dot" /> Encrypted</span>
            <button className="top-avatar" aria-label="Account" onClick={signOut}>{initials(user.email)}</button>
          </div>
        </header>
        {error && <div className="global-error" role="alert">{error}<button onClick={() => setError("")} aria-label="Dismiss error"><X size={15} /></button></div>}
        <LossLimitBanner trades={trades} settings={vault.settings} currency={vault.currency} />
        {view === "Trades" && <TradesPage trades={trades} executions={vault.executions} journal={vault.journal} currency={vault.currency} saving={saving} onSave={updateVault} />}
        {view === "Calendar" && <CalendarPage trades={trades} currency={vault.currency} />}
        {view === "Stats" && <StatsPage trades={trades} journal={vault.journal} currency={vault.currency} />}
        {view === "Risk" && <RiskPage settings={vault.settings} currency={vault.currency} saving={saving} onSave={updateVault} />}
        {view === "Overview" && (
          <Overview
            email={user.email}
            vault={vault}
            total={total}
            invested={invested}
            gain={gain}
            gainPercent={gainPercent}
            saving={saving}
            onNavigate={setView}
            onUpdate={updateHoldings}
          />
        )}
        {view === "Holdings" && (
          <HoldingsPage
            holdings={vault.holdings}
            currency={vault.currency}
            total={total}
            saving={saving}
            onUpdate={updateHoldings}
          />
        )}
        {view === "Security" && (
          <SecurityPage
            email={user.email}
            saving={saving}
            onChangePassphrase={changePassphrase}
            onLock={() => { setVaultKey(null); setVault(EMPTY_VAULT); }}
          />
        )}
        <footer className="page-footer"><span>PortfolioManager</span><span>Your data stays yours.</span></footer>
      </main>
    </div>
  );
}

function NavButton({ label, active, onClick, icon, count }: {
  label: string; active: boolean; onClick: () => void; icon: React.ReactNode; count?: number;
}) {
  return (
    <button className={`nav-item${active ? " active" : ""}`} onClick={onClick}>
      {icon}<span>{label}</span>{count !== undefined && count > 0 && <span className="nav-count">{count}</span>}
    </button>
  );
}

function AuthScreen({ onAuthenticated, error, setError }: {
  onAuthenticated: (user: User) => Promise<void>;
  error: string;
  setError: (message: string) => void;
}) {
  const [registering, setRegistering] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const user = registering ? await api.register(email, password) : await api.login(email, password);
      await onAuthenticated(user);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-art">
        <a className="brand brand-light" href="#"><span className="brand-mark">P</span><span className="brand-name">folio<span>manager</span></span></a>
        <div className="art-copy">
          <span className="eyebrow"><span className="status-dot" /> A clearer view of your wealth</span>
          <h1>Invest with<br /><em>intention.</em></h1>
          <p>One calm place to understand your portfolio. Completely private. Entirely yours.</p>
        </div>
        <div className="art-illustration" aria-hidden="true">
          <div className="art-grid" />
          <div className="art-label">A CALMER PICTURE <span>ILLUSTRATION</span></div>
          <div className="art-line" />
          <div className="art-points"><i /><i /><i /><i /><i /><i /></div>
          <div className="art-value">Made for you<span>.</span></div>
          <div className="art-caption"><span className="status-dot" /> A little more clarity, every day</div>
        </div>
        <div className="auth-art-foot"><span>PRIVATE BY DESIGN</span><span>01 — YOUR MONEY, IN VIEW</span></div>
      </section>
      <section className="auth-panel">
        <div className="auth-mobile-brand"><span className="brand-mark">P</span><span className="brand-name">folio<span>manager</span></span></div>
        <div className="auth-form-wrap">
          <div className="auth-heading"><span className="auth-kicker">{registering ? "GET STARTED" : "WELCOME BACK"}</span><h2>{registering ? "Create your account" : "Sign in to your account"}</h2><p>{registering ? "A more thoughtful way to manage your investments." : "Your portfolio is right where you left it."}</p></div>
          {error && <div className="form-error" role="alert">{error}</div>}
          <form onSubmit={submit} className="auth-form">
            <label htmlFor="email">Email address</label>
            <input id="email" type="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" />
            <div className="password-label"><label htmlFor="account-password">Password</label>{registering && <span>At least 12 characters</span>}</div>
            <div className="password-field">
              <input id="account-password" type={visible ? "text" : "password"} autoComplete={registering ? "new-password" : "current-password"} minLength={registering ? 12 : undefined} required maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" />
              <button type="button" className="password-toggle" onClick={() => setVisible(!visible)} aria-label={visible ? "Hide password" : "Show password"}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button>
            </div>
            <button className="primary-button auth-submit" disabled={busy}>{busy ? <span className="loader loader-light" /> : <>{registering ? "Create account" : "Sign in"} <ArrowRight size={16} /></>}</button>
          </form>
          <div className="auth-switch">{registering ? "Already have an account?" : "New to PortfolioManager?"}<button onClick={() => { setRegistering(!registering); setError(""); }}>{registering ? "Sign in" : "Create an account"}</button></div>
          <div className="auth-assurance"><LockKeyhole size={14} /><span>Your portfolio data is encrypted before it leaves your device.</span></div>
        </div>
        <div className="auth-panel-foot">© 2026 PortfolioManager <span>Built for your peace of mind</span></div>
      </section>
    </main>
  );
}

function UnlockScreen({ email, isNew, error, onUnlock, onSignOut }: {
  email: string; isNew: boolean; error: string; onUnlock: (passphrase: string, confirmation: string) => Promise<void>; onSignOut: () => void;
}) {
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    await onUnlock(passphrase, confirmation);
    setPassphrase("");
    setConfirmation("");
    setBusy(false);
  }

  return (
    <main className="unlock-page">
      <header className="unlock-header"><a className="brand" href="#"><span className="brand-mark">P</span><span className="brand-name">folio<span>manager</span></span></a><button className="text-button" onClick={onSignOut}><LogOut size={15} /> Sign out</button></header>
      <section className="unlock-card">
        <div className="unlock-icon"><Fingerprint size={25} /></div>
        <span className="auth-kicker">{isNew ? "ONE LAST STEP" : "WELCOME BACK"}</span>
        <h1>{isNew ? "Create your private vault" : "Unlock your vault"}</h1>
        <p>{isNew ? "Choose a passphrase to encrypt your portfolio. It never leaves this device." : "Enter your vault passphrase to decrypt your portfolio on this device."}</p>
        <div className="account-chip"><span className="avatar">{initials(email)}</span><span>{email}</span><BadgeCheck size={15} /></div>
        {error && <div className="form-error" role="alert">{error}</div>}
        <form className="auth-form" onSubmit={submit}>
          <label htmlFor="vault-passphrase">Vault passphrase</label>
          <div className="password-field">
            <input id="vault-passphrase" type={visible ? "text" : "password"} autoComplete="off" minLength={14} maxLength={128} required value={passphrase} onChange={(event) => setPassphrase(event.target.value)} placeholder="At least 14 characters" autoFocus />
            <button type="button" className="password-toggle" onClick={() => setVisible(!visible)} aria-label={visible ? "Hide passphrase" : "Show passphrase"}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button>
          </div>
          {isNew && <><label htmlFor="vault-confirm">Confirm passphrase</label><input id="vault-confirm" type={visible ? "text" : "password"} autoComplete="off" minLength={14} maxLength={128} required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} placeholder="Enter it one more time" /></>}
          {isNew && <div className="warning-note"><CircleHelp size={15} /><span>This passphrase cannot be reset. If you lose it, no one can recover your encrypted data.</span></div>}
          <button className="primary-button auth-submit" disabled={busy}>{busy ? <span className="loader loader-light" /> : <>{isNew ? "Create private vault" : "Unlock vault"} <ArrowRight size={16} /></>}</button>
        </form>
        <div className="unlock-foot"><LockKeyhole size={14} /> AES-256 encrypted · Key stays on your device</div>
      </section>
    </main>
  );
}

function Overview({ email, vault, total, invested, gain, gainPercent, saving, onNavigate, onUpdate }: {
  email: string; vault: VaultData; total: number; invested: number; gain: number; gainPercent: number; saving: boolean;
  onNavigate: (view: View) => void; onUpdate: (holdings: Holding[]) => Promise<boolean>;
}) {
  const [showForm, setShowForm] = useState(false);
  const chartData = useMemo(() => {
    const groups = new Map<string, number>();
    for (const holding of vault.holdings) {
      const value = holding.quantity * holding.currentPrice;
      groups.set(holding.type, (groups.get(holding.type) ?? 0) + value);
    }
    const entries = [...groups.entries()].sort((a, b) => b[1] - a[1]);
    let offset = 0;
    const segments = entries.map(([type, value], index) => {
      const percent = total > 0 ? (value / total) * 100 : 0;
      const start = offset;
      offset += percent;
      return { type, value, percent, start, color: COLORS[index % COLORS.length] };
    });
    const gradient = segments.length
      ? `conic-gradient(${segments.map((segment) => `${segment.color} ${segment.start}% ${segment.start + segment.percent}%`).join(", ")})`
      : "conic-gradient(#e9ede8 0% 100%)";
    return { segments, gradient };
  }, [vault.holdings, total]);

  return (
    <div className="content-wrap">
      <section className="welcome-row">
        <div><span className="eyebrow dark-eyebrow"><span className="status-dot" /> YOUR PORTFOLIO, AT A GLANCE</span><h1>Good to see you<span className="period">.</span></h1><p>Here’s how your investments are looking today.</p></div>
        <button className="primary-button add-button" onClick={() => setShowForm(true)}><Plus size={17} /> Add holding</button>
      </section>
      <section className="summary-grid" aria-label="Portfolio summary">
        <article className="summary-card total-card">
          <div className="summary-top"><span>Total portfolio value</span><span className="card-icon"><WalletCards size={17} /></span></div>
          <strong className="metric-value">{money(total, vault.currency)}</strong>
          <div className="summary-bottom"><span className="neutral-pill"><Landmark size={13} /> {vault.currency} portfolio</span><span>Across {vault.holdings.length} {vault.holdings.length === 1 ? "holding" : "holdings"}</span></div>
          <div className="card-corner-mark">01</div>
        </article>
        <article className="summary-card">
          <div className="summary-top"><span>Invested</span><span className="card-icon muted-icon"><SlidersHorizontal size={17} /></span></div>
          <strong className="metric-value">{money(invested, vault.currency)}</strong>
          <div className="summary-bottom"><span className="summary-note">Your total cost basis</span></div>
        </article>
        <article className="summary-card">
          <div className="summary-top"><span>Unrealized return</span><span className={`card-icon ${gain >= 0 ? "gain-icon" : "loss-icon"}`}>{gain >= 0 ? <ArrowUpRight size={17} /> : <ArrowDownRight size={17} />}</span></div>
          <strong className={`metric-value ${gain >= 0 ? "positive" : "negative"}`}>{gain > 0 ? "+" : ""}{money(gain, vault.currency)}</strong>
          <div className="summary-bottom"><span className={`return-pill ${gain >= 0 ? "positive-pill" : "negative-pill"}`}>{gain >= 0 ? "+" : ""}{gainPercent.toFixed(2)}%</span><span>Since purchase</span></div>
        </article>
      </section>

      <section className="overview-grid">
        <article className="panel allocation-panel">
          <div className="panel-heading"><div><h2>Allocation</h2><p>How your portfolio is distributed</p></div><button className="subtle-icon-button" onClick={() => onNavigate("Holdings")} aria-label="View all holdings"><ArrowRight size={17} /></button></div>
          {vault.holdings.length ? (
            <div className="allocation-content">
              <div className="donut-wrap"><div className="donut" style={{ background: chartData.gradient }}><div className="donut-center"><span>PORTFOLIO</span><strong>{money(total, vault.currency)}</strong></div></div></div>
              <div className="legend-list">{chartData.segments.map((segment) => <div className="legend-row" key={segment.type}><span className="legend-dot" style={{ backgroundColor: segment.color }} /><span className="legend-name">{segment.type}</span><strong>{segment.percent.toFixed(1)}%</strong><span>{money(segment.value, vault.currency)}</span></div>)}</div>
            </div>
          ) : <EmptyState compact title="Your allocation starts here" detail="Add your first holding to see your portfolio mix." onClick={() => setShowForm(true)} />}
        </article>

        <article className="panel holdings-preview">
          <div className="panel-heading"><div><h2>Top holdings</h2><p>Your biggest positions by value</p></div><button className="text-link" onClick={() => onNavigate("Holdings")}>View all <ArrowRight size={14} /></button></div>
          {vault.holdings.length ? (
            <div className="preview-list">{[...vault.holdings].sort((a, b) => b.quantity * b.currentPrice - a.quantity * a.currentPrice).slice(0, 4).map((holding) => {
              const value = holding.quantity * holding.currentPrice;
              const change = value - holding.quantity * holding.averageCost;
              return <div className="preview-row" key={holding.id}><div className={`holding-logo logo-${holding.type.toLowerCase()}`}>{initials(holding.symbol)}</div><div className="preview-name"><strong>{holding.symbol}</strong><span>{holding.name}</span></div><div className="preview-value"><strong>{money(value, vault.currency)}</strong><span className={change >= 0 ? "positive" : "negative"}>{change >= 0 ? "+" : ""}{money(change, vault.currency)}</span></div></div>;
            })}</div>
          ) : <EmptyState compact title="No holdings yet" detail="Positions you add will appear here." onClick={() => setShowForm(true)} />}
        </article>
      </section>

      <section className="bottom-note"><div className="note-icon"><LockKeyhole size={17} /></div><div><strong>A little peace of mind</strong><span>Your portfolio is encrypted on your device before it’s saved. {email} is the only account with access.</span></div><button onClick={() => onNavigate("Security")}>Security details <ArrowRight size={14} /></button></section>
      {showForm && <HoldingDialog currency={vault.currency} onClose={() => setShowForm(false)} onSave={async (holding) => {
        if (await onUpdate([...vault.holdings, holding])) setShowForm(false);
      }} />}
      {saving && <div className="save-indicator"><span className="loader" /> Saving encrypted vault…</div>}
    </div>
  );
}

function HoldingsPage({ holdings, currency, total, saving, onUpdate }: {
  holdings: Holding[]; currency: string; total: number; saving: boolean; onUpdate: (holdings: Holding[]) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Holding | null>(null);
  const filtered = holdings.filter((holding) => `${holding.symbol} ${holding.name} ${holding.type}`.toLowerCase().includes(query.toLowerCase()));

  async function upsert(holding: Holding): Promise<void> {
    const next = editing
      ? holdings.map((item) => item.id === editing.id ? holding : item)
      : [...holdings, holding];
    if (await onUpdate(next)) {
      setShowForm(false);
      setEditing(null);
    }
  }

  async function remove(holding: Holding): Promise<void> {
    if (!window.confirm(`Remove ${holding.symbol} from your portfolio?`)) return;
    await onUpdate(holdings.filter((item) => item.id !== holding.id));
  }

  return (
    <div className="content-wrap">
      <section className="welcome-row holdings-title-row"><div><span className="eyebrow dark-eyebrow"><span className="status-dot" /> YOUR INVESTMENTS</span><h1>Holdings<span className="period">.</span></h1><p>One place for every position in your portfolio.</p></div><button className="primary-button add-button" onClick={() => { setEditing(null); setShowForm(true); }}><Plus size={17} /> Add holding</button></section>
      <section className="holdings-toolbar"><div className="holdings-total"><span>Portfolio value</span><strong>{money(total, currency)}</strong></div><label className="search-field"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search holdings" aria-label="Search holdings" /></label></section>
      <section className="panel table-panel">
        {holdings.length ? <div className="table-scroll"><table><thead><tr><th>ASSET</th><th>TYPE</th><th>QUANTITY</th><th>AVG. COST</th><th>PRICE</th><th>MARKET VALUE</th><th>RETURN</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>
          {filtered.map((holding) => {
            const value = holding.quantity * holding.currentPrice;
            const cost = holding.quantity * holding.averageCost;
            const change = value - cost;
            const percent = cost ? (change / cost) * 100 : 0;
            return <tr key={holding.id} onDoubleClick={() => { setEditing(holding); setShowForm(true); }}>
              <td><div className="asset-cell"><div className={`holding-logo logo-${holding.type.toLowerCase()}`}>{initials(holding.symbol)}</div><div><strong>{holding.symbol}</strong><span>{holding.name}</span></div></div></td>
              <td><span className="type-chip">{holding.type}</span></td><td>{holding.quantity.toLocaleString(undefined, { maximumFractionDigits: 8 })}</td><td>{money(holding.averageCost, currency)}</td><td>{money(holding.currentPrice, currency)}</td>
              <td className="value-cell">{money(value, currency)}</td><td><span className={`table-return ${change >= 0 ? "positive-pill" : "negative-pill"}`}>{change >= 0 ? "+" : ""}{percent.toFixed(2)}%</span></td>
              <td><div className="row-actions"><button className="icon-button" onClick={() => { setEditing(holding); setShowForm(true); }} aria-label={`Edit ${holding.symbol}`} title="Edit"><SlidersHorizontal size={15} /></button><button className="icon-button delete-action" onClick={() => remove(holding)} aria-label={`Remove ${holding.symbol}`} title="Remove"><Trash2 size={15} /></button></div></td>
            </tr>;
          })}
          {!filtered.length && <tr><td colSpan={8} className="no-results">No holdings match “{query}”.</td></tr>}
        </tbody></table></div> : <EmptyState title="Your portfolio is ready for its first position" detail="Add a holding to start tracking your investments and understand your allocation." onClick={() => setShowForm(true)} />}
      </section>
      <div className="holdings-footnote"><LockKeyhole size={13} /> Positions are encrypted on this device before they are saved.</div>
      {showForm && <HoldingDialog currency={currency} initial={editing ?? undefined} onClose={() => { setShowForm(false); setEditing(null); }} onSave={upsert} />}
      {saving && <div className="save-indicator"><span className="loader" /> Saving encrypted vault…</div>}
    </div>
  );
}

function HoldingDialog({ currency, initial, onClose, onSave }: {
  currency: string; initial?: Holding; onClose: () => void; onSave: (holding: Holding) => Promise<void>;
}) {
  const [symbol, setSymbol] = useState(initial?.symbol ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [type, setType] = useState<HoldingType>(initial?.type ?? "Stock");
  const [quantity, setQuantity] = useState(initial?.quantity.toString() ?? "");
  const [averageCost, setAverageCost] = useState(initial?.averageCost.toString() ?? "");
  const [currentPrice, setCurrentPrice] = useState(initial?.currentPrice.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!symbol.trim() || !name.trim()) {
      setFormError("Enter both a ticker or symbol and an asset name.");
      return;
    }
    const values = [quantity, averageCost, currentPrice].map(Number);
    if (values.some((value) => !Number.isFinite(value) || value < 0) || values[0] <= 0) {
      setFormError("Enter a quantity greater than zero and valid, non-negative prices.");
      return;
    }
    setBusy(true);
    setFormError("");
    try {
      await onSave({
        id: initial?.id ?? crypto.randomUUID(),
        symbol: symbol.trim().toUpperCase(),
        name: name.trim(),
        type,
        quantity: values[0],
        averageCost: values[1],
        currentPrice: values[2],
      });
    } catch (cause) {
      setFormError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="holding-dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <header className="dialog-heading"><div><span className="auth-kicker">{initial ? "EDIT POSITION" : "NEW POSITION"}</span><h2 id="dialog-title">{initial ? "Update holding" : "Add a holding"}</h2></div><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={19} /></button></header>
        <p className="dialog-intro">Keep your portfolio up to date. Values are entered in {currency}; prices are manual and are not refreshed from a market feed.</p>
        {formError && <div className="form-error" role="alert">{formError}</div>}
        <form className="holding-form" onSubmit={submit}>
          <div className="form-grid"><div><label htmlFor="asset-symbol">Ticker / symbol</label><input id="asset-symbol" value={symbol} onChange={(event) => setSymbol(event.target.value)} required maxLength={15} placeholder="e.g. AAPL" /></div><div><label htmlFor="asset-type">Asset type</label><select id="asset-type" value={type} onChange={(event) => setType(event.target.value as HoldingType)}>{TYPES.map((item) => <option key={item}>{item}</option>)}</select></div></div>
          <div><label htmlFor="asset-name">Asset name</label><input id="asset-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} placeholder="e.g. Apple Inc." /></div>
          <div className="form-grid three-fields"><div><label htmlFor="asset-quantity">Quantity</label><input id="asset-quantity" type="number" step="any" min="0.00000001" value={quantity} onChange={(event) => setQuantity(event.target.value)} required placeholder="0" /></div><div><label htmlFor="asset-cost">Avg. cost ({currency})</label><input id="asset-cost" type="number" step="any" min="0" value={averageCost} onChange={(event) => setAverageCost(event.target.value)} required placeholder="0.00" /></div><div><label htmlFor="asset-price">Price ({currency})</label><input id="asset-price" type="number" step="any" min="0" value={currentPrice} onChange={(event) => setCurrentPrice(event.target.value)} required placeholder="0.00" /></div></div>
          <div className="dialog-actions"><button type="button" className="secondary-button" onClick={onClose}>Cancel</button><button className="primary-button" disabled={busy}>{busy ? <span className="loader loader-light" /> : <>{initial ? "Save changes" : "Add holding"} <ArrowRight size={15} /></>}</button></div>
        </form>
      </section>
    </div>
  );
}

function SecurityPage({ email, saving, onChangePassphrase, onLock }: {
  email: string; saving: boolean; onChangePassphrase: (passphrase: string) => Promise<boolean>; onLock: () => void;
}) {
  const [newPassphrase, setNewPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function change(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError("");
    setMessage("");
    if (newPassphrase.length < 14 || newPassphrase.length > 128) {
      setError("Use a passphrase between 14 and 128 characters.");
      return;
    }
    if (newPassphrase !== confirmPassphrase) {
      setError("The passphrases do not match.");
      return;
    }
    const updated = await onChangePassphrase(newPassphrase);
    if (updated) {
      setMessage("Your vault has been re-encrypted with the new passphrase.");
      setNewPassphrase("");
      setConfirmPassphrase("");
    }
  }

  return (
    <div className="content-wrap security-wrap">
      <section className="welcome-row"><div><span className="eyebrow dark-eyebrow"><span className="status-dot" /> YOUR PRIVACY</span><h1>Security<span className="period">.</span></h1><p>Understand how your private vault is protected.</p></div></section>
      <div className="security-banner"><div className="security-banner-icon"><ShieldCheck size={24} /></div><div><span className="auth-kicker">END-TO-END ENCRYPTED</span><h2>Your data is yours. Full stop.</h2><p>Portfolio details are encrypted in your browser before they reach the server. Your vault passphrase is never sent or stored.</p></div><BadgeCheck size={19} className="verified-icon" /></div>
      <section className="security-list panel">
        <div className="security-row"><div className="security-row-icon"><KeyRound size={18} /></div><div className="security-row-copy"><strong>Vault encryption</strong><span>AES-256-GCM · PBKDF2-SHA-256 with 600,000 iterations</span></div><span className="security-badge">ACTIVE</span></div>
        <div className="security-row"><div className="security-row-icon"><Fingerprint size={18} /></div><div className="security-row-copy"><strong>Account</strong><span>{email} · Passwords are protected with scrypt</span></div><span className="security-badge">PROTECTED</span></div>
        <div className="security-row"><div className="security-row-icon"><LockKeyhole size={18} /></div><div className="security-row-copy"><strong>Session</strong><span>HttpOnly, SameSite cookies · encrypted data is never cached offline</span></div><button className="text-link" onClick={onLock}>Lock vault <ArrowRight size={14} /></button></div>
      </section>
      <section className="panel passphrase-panel"><div className="panel-heading"><div><h2>Change vault passphrase</h2><p>Your portfolio will be encrypted again with the new passphrase.</p></div><KeyRound size={18} className="panel-heading-icon" /></div>
        {error && <div className="form-error" role="alert">{error}</div>}{message && <div className="form-success" role="status">{message}</div>}
        <form className="passphrase-form" onSubmit={change}><div><label htmlFor="new-vault-passphrase">New passphrase</label><input id="new-vault-passphrase" type="password" autoComplete="new-password" minLength={14} maxLength={128} required value={newPassphrase} onChange={(event) => setNewPassphrase(event.target.value)} placeholder="At least 14 characters" /></div><div><label htmlFor="confirm-vault-passphrase">Confirm new passphrase</label><input id="confirm-vault-passphrase" type="password" autoComplete="new-password" minLength={14} maxLength={128} required value={confirmPassphrase} onChange={(event) => setConfirmPassphrase(event.target.value)} placeholder="Enter it again" /></div><button className="primary-button" disabled={saving}>{saving ? <span className="loader loader-light" /> : <>Update passphrase <ArrowRight size={15} /></>}</button></form>
      </section>
      <div className="security-caution"><CircleHelp size={16} /><span><strong>Keep your passphrase safe.</strong> It cannot be reset or recovered. Losing it means losing access to your encrypted portfolio. Save a copy somewhere secure.</span></div>
    </div>
  );
}

function EmptyState({ title, detail, onClick, compact = false }: {
  title: string; detail: string; onClick: () => void; compact?: boolean;
}) {
  return <div className={`empty-state${compact ? " empty-compact" : ""}`}><div className="empty-icon"><BriefcaseBusiness size={19} /></div><strong>{title}</strong><span>{detail}</span><button className="text-link" onClick={onClick}>Add a holding <ArrowRight size={14} /></button></div>;
}
