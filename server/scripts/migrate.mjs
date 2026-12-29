#!/usr/bin/env node
// Applies schema.sql (idempotent baseline) and then any migrations/*.sql file
// not yet recorded in the _migrations table, in filename order. On a brand
// new database, schema.sql already reflects every migration below, so those
// files are recorded as applied without being re-run (several are destructive
// ALTERs that only make sense against a database created before schema.sql
// absorbed them) - this is what removes the "did I remember to run the new
// migration on prod" step from every schema change.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const target = process.argv.includes("--remote") ? "--remote" : "--local";
const dbName = "mailtrack";
const serverDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const migrationsDir = path.join(serverDir, "src", "db", "migrations");
const schemaPath = path.join(serverDir, "src", "db", "schema.sql");

// Invoke wrangler's own JS entrypoint with `node` directly instead of the
// `npx`/`wrangler` shell shims - on Windows those are .cmd files that only
// run through cmd.exe, which re-tokenizes argv and mangles the quotes/spaces
// in SQL passed via --command. `node <script>.js ...args` is a plain argv
// exec with no shell involved, so nothing gets re-parsed.
const wranglerBin = path.join(serverDir, "node_modules", "wrangler", "bin", "wrangler.js");

function d1(args) {
  return execFileSync(
    process.execPath,
    [wranglerBin, "d1", "execute", dbName, target, "--json", ...args],
    { encoding: "utf8", cwd: serverDir },
  );
}

function d1Command(sql) {
  return JSON.parse(d1(["--command", sql]))[0].results;
}

// Doesn't parse the output: with --remote, wrangler prints upload progress
// around the JSON. A failure still throws, through the exit code.
function d1File(file) {
  d1(["--file", file]);
}

const MIGRATION_NAME_PATTERN = /^[\w.-]+\.sql$/;

function assertSafeName(name) {
  if (!MIGRATION_NAME_PATTERN.test(name)) {
    throw new Error(`Refusing to run migration with unexpected filename: ${name}`);
  }
}

/**
 * Runs a migration and records it in the same execution.
 *
 * These used to be two separate `wrangler d1 execute` calls, so a failure
 * between them left the migration applied but unrecorded - and the next run
 * would apply it a second time, which for the ALTER-based migrations means a
 * hard failure (or worse, a partially reapplied schema). D1 applies all the
 * statements in one file as a single batch, so appending the bookkeeping
 * INSERT to the migration's own SQL makes "applied" and "recorded" atomic.
 *
 * The filename is checked against MIGRATION_NAME_PATTERN before it reaches
 * this string literal.
 */
function applyMigrationAtomically(file) {
  const sql = readFileSync(path.join(migrationsDir, file), "utf8");
  const combined = `${sql}\nINSERT INTO _migrations (name) VALUES ('${file}');\n`;

  const dir = mkdtempSync(path.join(tmpdir(), "readtrace-migrate-"));
  const tmpFile = path.join(dir, file);
  try {
    writeFileSync(tmpFile, combined, "utf8");
    d1File(tmpFile);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Whether a migration's effect is already present in the emails table.
 *
 * Matters for a database that predates the _migrations table, including one
 * where an earlier run stopped partway. Previously that case was treated as
 * "nothing applied", so every migration re-ran against a database that already
 * had the changes - and the two ALTER-based ones fail outright on a
 * duplicate/missing column.
 *
 * A migration only needs an entry here if re-running it would fail. Anything
 * written with IF NOT EXISTS / IF EXISTS, INSERT OR IGNORE or a guarded UPDATE
 * (0004 onwards) is safe to reapply and is deliberately absent.
 */
const ALREADY_SATISFIED = {
  "0002_add_sender_and_reply.sql": (columns) => columns.includes("sender"),
  "0003_remove_users_table.sql": (columns) => !columns.includes("user_id"),
};

// Read before schema.sql runs, since that creates the emails table if missing.
const tables = d1Command("SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name);
const emailsColumns = tables.includes("emails")
  ? d1Command("PRAGMA table_info(emails)").map((r) => r.name)
  : [];

const isFreshDatabase = !tables.includes("emails");

console.log(`Applying schema.sql (${target})...`);
d1File(schemaPath);

d1Command(
  "CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))",
);

const migrationFiles = readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

for (const file of migrationFiles) assertSafeName(file);

if (isFreshDatabase) {
  for (const file of migrationFiles) {
    d1Command(`INSERT OR IGNORE INTO _migrations (name) VALUES ('${file}')`);
    console.log(`Marked ${file} as already satisfied by a fresh schema.`);
  }
} else {
  const applied = new Set(d1Command("SELECT name FROM _migrations").map((r) => r.name));

  for (const file of migrationFiles) {
    if (applied.has(file)) continue;

    if (ALREADY_SATISFIED[file]?.(emailsColumns)) {
      d1Command(`INSERT OR IGNORE INTO _migrations (name) VALUES ('${file}')`);
      console.log(`Marked ${file} as already present in this pre-existing database.`);
      continue;
    }

    console.log(`Applying migration ${file}...`);
    applyMigrationAtomically(file);
  }
}

console.log("Migrations up to date.");
