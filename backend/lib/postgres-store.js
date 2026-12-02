import pg from "pg";
import { parseDatabaseUrl } from "./settings.js";

// channel_binding=require means no connection without it, but the driver only prefers it, so refuse here before
// anything derived from the password is sent.
// shortcut: relies on pg 8.23 authentication handlers; recheck them when upgrading pg.
export class ChannelBoundClient extends pg.Client {
  refuse() { this.connection.emit("error", new Error("PostgreSQL did not use channel binding, which this connection requires.")); }
  _handleAuthCleartextPassword() { this.refuse(); }
  _handleAuthMD5Password() { this.refuse(); }
  _handleAuthSASL(message) {
    if (!message.mechanisms.includes("SCRAM-SHA-256-PLUS") || !this.connection.stream.getPeerCertificate) return this.refuse();
    this.bound = true;
    super._handleAuthSASL(message);
  }
  _handleReadyForQuery(message) {
    if (this._connecting && !this.bound) return this.refuse(); // a server that asks for no password at all
    super._handleReadyForQuery(message);
  }
}

/** Run `work` in one transaction on a checked-out connection, and discard a connection that cannot be trusted again. */
export async function runTransaction(connection, work) {
  // The pool does not listen to a checked-out connection, and an unheard "error" event ends the process.
  let broken;
  const lost = (error) => { broken = error; console.error("A PostgreSQL connection closed.", error.code || ""); };
  connection.on("error", lost);
  try {
    await execute(connection, "BEGIN");
    await work();
    await execute(connection, "COMMIT");
  } catch (error) {
    await connection.query("ROLLBACK").catch((failed) => { broken ||= failed; });
    throw error;
  } finally {
    if (!broken) connection.removeListener("error", lost); // a discarded connection may still report errors
    connection.release(broken);
  }
}

function createPool(url) {
  const config = parseDatabaseUrl(url);
  if (!config) throw new Error("Enter a valid PostgreSQL connection URL.");
  const { requireChannelBinding, ...connection } = config;
  const pool = new pg.Pool({ ...connection, ...(requireChannelBinding && { Client: ChannelBoundClient }), max: 5,
    // connect: a sleeping hosted database can take several seconds to wake
    connectionTimeoutMillis: 15000, query_timeout: 8000, application_name: "cuelensa" });
  pool.on("error", error => console.error("A PostgreSQL connection closed.", error.code || ""));
  return pool;
}

export async function testPostgres(url) {
  const pool = createPool(url);
  try { await pool.query("SELECT 1"); }
  finally { await pool.end(); }
}

export async function openPostgres(url) {
  const pool = createPool(url);
  try {
    await pool.query(`
      BEGIN;
      SELECT pg_advisory_xact_lock(1981751027);
      CREATE SCHEMA IF NOT EXISTS cuelensa;
      CREATE TABLE IF NOT EXISTS cuelensa.clients (
        id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, record TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cuelensa.meetings (
        id TEXT PRIMARY KEY, client_id TEXT NOT NULL, started_at TEXT NOT NULL, record TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS meetings_client_date ON cuelensa.meetings (client_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS meetings_date ON cuelensa.meetings (started_at DESC);
      COMMIT;
    `);
  } catch (error) {
    await pool.end();
    throw error;
  }
  const prepare = (sql, connection = pool) => {
    let parameter = 0;
    const statement = sql.replace(/\b(clients|meetings)\b/g, "cuelensa.$1").replace(/\?/g, () => `$${++parameter}`);
    return {
      all: async (...args) => (await execute(connection, statement, args)).rows,
      get: async (...args) => (await execute(connection, statement, args)).rows[0],
      run: (...args) => execute(connection, statement, args),
    };
  };
  return {
    prepare,
    async writeBatch(commands) {
      const connection = await pool.connect().catch(() => { throw new Error("The workspace database is unavailable."); });
      await runTransaction(connection, async () => {
        for (const [sql, args] of commands) await prepare(sql, connection).run(...args);
      });
    },
  };
}

async function execute(connection, sql, args) {
  try { return await connection.query(sql, args); }
  catch (error) {
    console.error("PostgreSQL workspace query failed.", error.code || "");
    throw new Error("The workspace database operation failed.");
  }
}
