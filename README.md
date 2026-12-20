# PortfolioManager

A responsive personal portfolio tracker built around one principle: **your portfolio data is yours**. Position data is encrypted in your browser before it is sent to the API. The server stores only encrypted vault contents.

## Features

- Responsive dashboard, allocation breakdown, and searchable holdings.
- Create, edit, and remove manually tracked stocks, ETFs, crypto, bonds, cash, and other assets.
- Cost basis, current value, and unrealized return calculations in USD.
- Account registration, password login, and secure server-side sessions.
- End-to-end encrypted vault using browser Web Crypto (AES-256-GCM and PBKDF2-SHA-256).
- Changeable vault passphrase, explicit lock control, and optimistic concurrency checks.
- Installable PWA shell. Private API responses and decrypted portfolio data are not cached for offline use.
- Docker deployment with persistent SQLite storage.

## Requirements

- Node.js 22 or newer and npm.
- Docker and Docker Compose for containerized setup/deployment (optional).

## Local development

```powershell
npm install
npm run dev
```

Open the Vite URL printed in the terminal (normally `http://localhost:5173`). The API runs on `http://localhost:3001`; Vite proxies `/api` to it. SQLite data is created at `data/portfolio.db`.

Optional configuration: copy `.env.example` to `.env` and set `PORT`, `APP_ORIGIN`, and `DATABASE_PATH`. The development server loads environment variables from the shell; for example, in PowerShell:

```powershell
$env:APP_ORIGIN = "http://localhost:5173"
$env:DATABASE_PATH = "./data/portfolio.db"
npm run dev
```

## Production with Docker

Set `APP_ORIGIN` to the exact public HTTPS origin before starting the service. Put TLS termination in front of the container, forward requests to port `3001`, and preserve the original host/protocol headers. Keep the mounted data volume and back it up securely.

```powershell
$env:APP_ORIGIN = "https://portfolio.example.com"
docker compose up --build -d
```

The app is served at `http://localhost:3001` by default; configure a reverse proxy and HTTPS for production. The SQLite database is stored in the `portfolio-data` Docker volume. Use a single application instance with this SQLite deployment; move to a shared database and shared session storage before horizontally scaling.

For a manual production run, build with `npm ci && npm run build`, then set `NODE_ENV=production`, `APP_ORIGIN`, `PORT`, and `DATABASE_PATH` before `npm start`. Production mode requires an HTTPS `APP_ORIGIN` and enables secure session cookies.

## Encryption and account recovery

The account password is used only for account authentication and is stored as a scrypt hash. A separate vault passphrase is used only in the browser to derive an AES-256-GCM key. Its salt is public; the passphrase and derived key are never sent to or stored by the API. Fresh random nonces and authenticated encryption are used for each vault save. The API validates ciphertext shape and stores the encrypted blob with a revision number; it cannot search or calculate over portfolio contents.

**The vault passphrase cannot be reset.** If it is lost, the server cannot recover the portfolio. Changing it requires an unlocked vault and re-encrypts the current contents. Use a strong, unique passphrase and keep a secure backup.

This protects stored portfolio data from a database-only compromise. A web app still depends on the integrity of the device, browser, deployed application code, and HTTPS connection. A compromised device or malicious server-delivered client code could access a vault while it is unlocked. Account email, session metadata, and the time/size of encrypted saves are not encrypted. The service worker caches only the application shell, never API data. Market Prices are manually entered in USD; this app does not connect to a broker or market-data provider and does not provide investment advice.

## Project layout

```text
client/       React + TypeScript frontend, Web Crypto, PWA shell
server/       Express API, authentication, SQLite persistence
data/         Local SQLite database (ignored by Git)
```

## Checks

```powershell
npm test
npm run typecheck
npm run build
```

Tests cover password/session and encrypted-vault API behavior, stale-write rejection, origin validation, payload validation, and browser encryption/decryption.

## Security notes

- Keep `.env`, the SQLite database, and its backups private; never commit credentials or production data.
- Serve production traffic exclusively over HTTPS and set `APP_ORIGIN` to the exact origin.
- Use a unique account password and a separate strong vault passphrase.
- There is no brokerage integration, automatic quote feed, or financial-advice functionality.
