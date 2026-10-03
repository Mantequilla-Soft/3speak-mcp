import Database from "better-sqlite3";
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.js";

mkdirSync(dirname(config.dbPath), { recursive: true });

export const db = new Database(config.dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 3000");

db.exec(`
CREATE TABLE IF NOT EXISTS clients (
  client_id   TEXT PRIMARY KEY,
  data        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

-- An /oauth/authorize request waiting for the user to sign in.
CREATE TABLE IF NOT EXISTS auth_requests (
  id          TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL,
  params      TEXT NOT NULL,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS challenges (
  id              TEXT PRIMARY KEY,
  auth_request_id TEXT NOT NULL,
  username        TEXT NOT NULL,
  challenge       TEXT NOT NULL,
  expires_at      INTEGER NOT NULL,
  used            INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS auth_codes (
  code_hash      TEXT PRIMARY KEY,
  client_id      TEXT NOT NULL,
  username       TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  redirect_uri   TEXT NOT NULL,
  resource       TEXT,
  scopes         TEXT NOT NULL,
  expires_at     INTEGER NOT NULL,
  used           INTEGER NOT NULL DEFAULT 0
);

-- Only HMACs of tokens are stored. family_id groups an access/refresh chain.
CREATE TABLE IF NOT EXISTS tokens (
  hash        TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('access','refresh')),
  client_id   TEXT NOT NULL,
  username    TEXT NOT NULL,
  scopes      TEXT NOT NULL,
  resource    TEXT,
  family_id   TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,
  rotated_at  INTEGER,
  revoked_at  INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tokens_family ON tokens(family_id);

CREATE TABLE IF NOT EXISTS actions (
  id          TEXT PRIMARY KEY,
  account     TEXT NOT NULL,
  client_id   TEXT NOT NULL,
  kind        TEXT NOT NULL,
  summary     TEXT NOT NULL,
  details     TEXT NOT NULL,
  ops         TEXT NOT NULL,
  key_type    TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  trx_id      TEXT,
  block_num   INTEGER,
  done_at     INTEGER
);
CREATE INDEX IF NOT EXISTS actions_account ON actions(account, created_at);
`);

export const now = () => Math.floor(Date.now() / 1000);

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** HMAC so a leaked database alone cannot be used to look up live tokens. */
export function hashToken(token: string): string {
  return createHmac("sha256", config.tokenPepper || "dev-pepper").update(token).digest("base64url");
}

/** Drops expired rows. Runs every few minutes. */
export function sweep() {
  const t = now();
  db.prepare("DELETE FROM auth_requests WHERE expires_at < ?").run(t);
  db.prepare("DELETE FROM challenges WHERE expires_at < ?").run(t - 60);
  db.prepare("DELETE FROM auth_codes WHERE expires_at < ?").run(t - 60);
  db.prepare("DELETE FROM tokens WHERE expires_at < ?").run(t - 86400);
  // keep finished/expired actions 7 days for action_status and support questions
  db.prepare("UPDATE actions SET status = 'expired' WHERE status = 'pending' AND expires_at < ?").run(t);
  db.prepare("DELETE FROM actions WHERE created_at < ?").run(t - 7 * 86400);
}
