import express from "express";
import path from "node:path";
import dotenv from "dotenv";
import { createApp } from "./app";
import { createDatabase } from "./db";

const projectRoot = path.resolve(__dirname, "../..");
dotenv.config({ path: path.join(projectRoot, ".env") });

const port = Number(process.env.PORT ?? 3001);
const appOrigin = process.env.APP_ORIGIN ?? "http://localhost:5173";
const configuredDatabasePath = process.env.DATABASE_PATH ?? "./data/portfolio.db";
const databasePath = configuredDatabasePath === ":memory:" || path.isAbsolute(configuredDatabasePath)
  ? configuredDatabasePath
  : path.resolve(projectRoot, configuredDatabasePath);
const production = process.env.NODE_ENV === "production";
const allowRegistration = process.env.ALLOW_REGISTRATION !== "false";

if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a valid TCP port.");
const configuredOrigin = new URL(appOrigin);
if (configuredOrigin.origin !== appOrigin) throw new Error("APP_ORIGIN must contain only the scheme, host, and optional port.");
if (production && configuredOrigin.protocol !== "https:") throw new Error("APP_ORIGIN must use HTTPS in production.");

const db = createDatabase(databasePath);
const app = createApp({ db, appOrigin, production, allowRegistration });

if (production) {
  const clientPath = path.resolve(__dirname, "../../client/dist");
  app.use(express.static(clientPath, { index: false, maxAge: "1h" }));
  app.get("*", (_req, res) => res.sendFile(path.join(clientPath, "index.html")));
}

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`PortfolioManager API listening on port ${port}`);
});

function shutdown(): void {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
