import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { hashPassword, hashSessionToken, randomToken, verifyPassword } from "./security";

const COOKIE_NAME = "pm_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Room for years of fills: about 8 MB of base64 ciphertext.
const MAX_CIPHERTEXT_LENGTH = 8_000_000;

interface AppOptions {
  db: Database.Database;
  appOrigin: string;
  production?: boolean;
  /** Set to false after creating your own account so nobody else can sign up. */
  allowRegistration?: boolean;
}

interface AuthenticatedRequest extends Request {
  userId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sendError(res: Response, status: number, error: string): void {
  res.status(status).json({ error });
}

export function createApp({ db, appOrigin, production = false, allowRegistration = true }: AppOptions): express.Express {
  const app = express();
  app.disable("x-powered-by");
  if (production) app.set("trust proxy", 1);
  app.use(helmet({ hsts: production ? { maxAge: 31_536_000, includeSubDomains: true } : false }));
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  // The vault route needs room for the encrypted trade history; every other route stays small.
  app.use("/api/vault", express.json({ limit: "12mb", strict: true }));
  app.use(express.json({ limit: "1mb", strict: true }));
  app.use(cookieParser());

  app.use("/api", (req, res, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const origin = req.get("origin");
      if (origin && origin !== appOrigin) return sendError(res, 403, "Request origin is not allowed.");
    }
    next();
  });

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: "Too many authentication attempts. Try again later." },
  });

  function setSessionCookie(res: Response, token: string): void {
    res.cookie(COOKIE_NAME, token, {
      httpOnly: true,
      secure: production,
      sameSite: "strict",
      path: "/",
      maxAge: SESSION_TTL_MS,
    });
  }

  // Hashing a dummy password when the email is unknown keeps login time the same,
  // so response timing does not reveal which emails have accounts.
  const dummySalt = randomToken(16);
  const dummyHash = hashPassword("not-a-real-password", dummySalt);

  async function createSession(userId: string, res: Response): Promise<void> {
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
    const token = randomToken();
    const expiresAt = Date.now() + SESSION_TTL_MS;
    db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .run(hashSessionToken(token), userId, expiresAt);
    setSessionCookie(res, token);
  }

  const requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const token = req.cookies[COOKIE_NAME];
    if (typeof token !== "string" || token.length < 20) {
      sendError(res, 401, "Please sign in to continue.");
      return;
    }
    const session = db.prepare(
      "SELECT user_id AS userId, expires_at AS expiresAt FROM sessions WHERE token_hash = ?",
    ).get(hashSessionToken(token)) as { userId: string; expiresAt: number } | undefined;
    if (!session || session.expiresAt <= Date.now()) {
      if (session) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashSessionToken(token));
      res.clearCookie(COOKIE_NAME, { httpOnly: true, secure: production, sameSite: "strict", path: "/" });
      sendError(res, 401, "Your session has expired. Please sign in again.");
      return;
    }
    req.userId = session.userId;
    next();
  };

  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

  app.post("/api/auth/register", authLimiter, async (req, res, next) => {
    try {
      if (!allowRegistration) return sendError(res, 403, "New accounts are turned off on this server.");
      const { email, password } = req.body ?? {};
      if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendError(res, 400, "Enter a valid email address.");
      }
      if (typeof password !== "string" || password.length < 12 || password.length > 128) {
        return sendError(res, 400, "Use an account password between 12 and 128 characters.");
      }

      const id = randomUUID();
      const passwordSalt = randomToken(16);
      const vaultSalt = randomToken(16);
      const passwordHash = await hashPassword(password, passwordSalt);
      try {
        db.prepare(
          "INSERT INTO users (id, email, password_hash, password_salt, vault_salt, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        ).run(id, email.trim().toLowerCase(), passwordHash, passwordSalt, vaultSalt, new Date().toISOString());
      } catch (error) {
        if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
          return sendError(res, 409, "An account with that email already exists.");
        }
        throw error;
      }
      await createSession(id, res);
      return res.status(201).json({ id, email: email.trim().toLowerCase(), vaultSalt });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/auth/login", authLimiter, async (req, res, next) => {
    try {
      const { email, password } = req.body ?? {};
      if (typeof email !== "string" || typeof password !== "string" || email.length > 254 || password.length > 128) {
        return sendError(res, 400, "Enter your email and password.");
      }
      const user = db.prepare(
        "SELECT id, email, password_hash AS passwordHash, password_salt AS passwordSalt, vault_salt AS vaultSalt FROM users WHERE email = ?",
      ).get(email.trim().toLowerCase()) as {
        id: string; email: string; passwordHash: string; passwordSalt: string; vaultSalt: string;
      } | undefined;
      if (!user) {
        await verifyPassword(password, dummySalt, await dummyHash);
        return sendError(res, 401, "Email or password is incorrect.");
      }
      if (!(await verifyPassword(password, user.passwordSalt, user.passwordHash))) {
        return sendError(res, 401, "Email or password is incorrect.");
      }
      await createSession(user.id, res);
      return res.json({ id: user.id, email: user.email, vaultSalt: user.vaultSalt });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/auth/logout", requireAuth, (req: AuthenticatedRequest, res) => {
    const token = req.cookies[COOKIE_NAME] as string;
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashSessionToken(token));
    res.clearCookie(COOKIE_NAME, { httpOnly: true, secure: production, sameSite: "strict", path: "/" });
    res.status(204).end();
  });

  app.get("/api/auth/me", (req, res) => {
    const token = req.cookies[COOKIE_NAME];
    if (typeof token !== "string" || token.length < 20) return res.json(null);
    const tokenHash = hashSessionToken(token);
    const session = db.prepare("SELECT user_id AS userId, expires_at AS expiresAt FROM sessions WHERE token_hash = ?")
      .get(tokenHash) as { userId: string; expiresAt: number } | undefined;
    if (!session || session.expiresAt <= Date.now()) {
      if (session) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
      res.clearCookie(COOKIE_NAME, { httpOnly: true, secure: production, sameSite: "strict", path: "/" });
      return res.json(null);
    }
    const user = db.prepare("SELECT id, email, vault_salt AS vaultSalt FROM users WHERE id = ?")
      .get(session.userId) as { id: string; email: string; vaultSalt: string } | undefined;
    return res.json(user ?? null);
  });

  app.get("/api/vault", requireAuth, (req: AuthenticatedRequest, res) => {
    const user = db.prepare("SELECT vault_salt AS vaultSalt FROM users WHERE id = ?")
      .get(req.userId) as { vaultSalt: string } | undefined;
    if (!user) return sendError(res, 401, "Account was not found.");
    const vault = db.prepare(
      "SELECT iv, ciphertext, revision, updated_at AS updatedAt FROM vaults WHERE user_id = ?",
    ).get(req.userId) as { iv: string; ciphertext: string; revision: number; updatedAt: string } | undefined;
    return res.json({
      vaultSalt: user.vaultSalt,
      revision: vault?.revision ?? 0,
      updatedAt: vault?.updatedAt ?? null,
      encrypted: vault ? { iv: vault.iv, ciphertext: vault.ciphertext } : null,
    });
  });

  app.put("/api/vault", requireAuth, (req: AuthenticatedRequest, res) => {
    const { iv, ciphertext, expectedRevision } = req.body ?? {};
    if (
      typeof iv !== "string" || !/^[A-Za-z0-9_-]{16}$/.test(iv) ||
      typeof ciphertext !== "string" || ciphertext.length < 1 ||
      ciphertext.length > MAX_CIPHERTEXT_LENGTH || !/^[A-Za-z0-9_-]+$/.test(ciphertext) ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    ) {
      return sendError(res, 400, "Encrypted vault payload is invalid.");
    }
    const now = new Date().toISOString();
    const update = db.transaction(() => {
      const existing = db.prepare("SELECT revision FROM vaults WHERE user_id = ?")
        .get(req.userId) as { revision: number } | undefined;
      if ((existing?.revision ?? 0) !== expectedRevision) return null;
      const revision = expectedRevision + 1;
      db.prepare(`
        INSERT INTO vaults (user_id, iv, ciphertext, revision, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          iv = excluded.iv, ciphertext = excluded.ciphertext,
          revision = excluded.revision, updated_at = excluded.updated_at
      `).run(req.userId, iv, ciphertext, revision, now);
      return revision;
    });
    const revision = update();
    if (revision === null) return sendError(res, 409, "This vault changed in another session. Reload before saving.");
    return res.json({ revision, updatedAt: now });
  });

  app.use("/api", (_req, res) => sendError(res, 404, "API route not found."));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (err instanceof SyntaxError && "body" in err) return sendError(res, 400, "Request body must be valid JSON.");
    if (typeof err === "object" && err !== null && "type" in err && err.type === "entity.too.large") {
      return sendError(res, 413, "Request body is too large.");
    }
    console.error("Request failed:", err);
    return sendError(res, 500, "Something went wrong. Please try again.");
  });

  return app;
}
