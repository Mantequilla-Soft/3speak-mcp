// Daily SQLite backup (online, consistent), keeps the newest 7.
// Run by the 3speak-mcp-backup.timer: node scripts/backup.mjs
import Database from "better-sqlite3";
import { mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";

const dbPath = process.env.DB_PATH || "./data/mcp.sqlite";
const dir = process.env.BACKUP_DIR || join(dirname(dbPath), "backups");
const keep = Number(process.env.BACKUP_KEEP || 7);
mkdirSync(dir, { recursive: true, mode: 0o700 });

const stamp = new Date().toISOString().slice(0, 10);
const target = join(dir, `mcp-${stamp}.sqlite`);
const db = new Database(dbPath, { readonly: true, fileMustExist: true });
await db.backup(target);
db.close();

const files = readdirSync(dir).filter((f) => /^mcp-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f)).sort();
for (const f of files.slice(0, Math.max(0, files.length - keep))) unlinkSync(join(dir, f));
console.log(`backup written: ${target} (kept ${Math.min(files.length, keep)})`);
