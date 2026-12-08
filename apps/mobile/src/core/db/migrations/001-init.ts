import type { LocalMigration } from "../migrate";

/**
 * Tablas del núcleo de la base local (05-clientes-y-api.md, apartado 6.2).
 * `outbox` solo admite migraciones ADITIVAS y nunca se borra con elementos pendientes.
 */
export const migration001: LocalMigration = {
  version: 1,
  name: "init",
  up(db) {
    db.execSync(`
      CREATE TABLE outbox (
        id TEXT PRIMARY KEY NOT NULL,
        household_id TEXT NOT NULL,
        procedure TEXT NOT NULL,
        input TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        attachment_local_uri TEXT,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENDING', 'FAILED')),
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error_code TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX outbox_status_created_at ON outbox (status, created_at);
      CREATE TABLE sync_state (
        household_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        revision INTEGER NOT NULL,
        PRIMARY KEY (household_id, scope)
      );
    `);
  },
};
