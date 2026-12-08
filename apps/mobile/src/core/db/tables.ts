import type { SqlDriver } from "./driver";

// Capa TIPADA de las tablas del núcleo: cada consulta declara el tipo de su fila y nadie
// fuera de `@/core/db` escribe SQL. La lógica de la cola (reintentos, envío) y de la
// sincronización vive en `@/core/outbox` y `@/core/sync` (PENDIENTES).

export type OutboxStatus = "PENDING" | "SENDING" | "FAILED";

export interface OutboxEntry {
  id: string;
  householdId: string;
  /** Procedimiento del contrato, p. ej. "lists.items.create". */
  procedure: string;
  /** Entrada del procedimiento, tal como la define el contrato. */
  input: unknown;
  idempotencyKey: string;
  attachmentLocalUri: string | null;
  status: OutboxStatus;
  attempts: number;
  lastErrorCode: string | null;
  createdAt: string;
}

interface OutboxRow {
  id: string;
  household_id: string;
  procedure: string;
  input: string;
  idempotency_key: string;
  attachment_local_uri: string | null;
  status: OutboxStatus;
  attempts: number;
  last_error_code: string | null;
  created_at: string;
}

const toEntry = (row: OutboxRow): OutboxEntry => ({
  id: row.id,
  householdId: row.household_id,
  procedure: row.procedure,
  input: JSON.parse(row.input) as unknown,
  idempotencyKey: row.idempotency_key,
  attachmentLocalUri: row.attachment_local_uri,
  status: row.status,
  attempts: row.attempts,
  lastErrorCode: row.last_error_code,
  createdAt: row.created_at,
});

export type NewOutboxEntry = Pick<OutboxEntry, "id" | "householdId" | "procedure" | "input" | "idempotencyKey" | "createdAt"> & {
  attachmentLocalUri?: string | null;
};

export function outboxTable(db: SqlDriver) {
  return {
    insert(entry: NewOutboxEntry): void {
      db.runSync(
        `INSERT INTO outbox (id, household_id, procedure, input, idempotency_key, attachment_local_uri, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.id,
          entry.householdId,
          entry.procedure,
          JSON.stringify(entry.input),
          entry.idempotencyKey,
          entry.attachmentLocalUri ?? null,
          entry.createdAt,
        ],
      );
    },
    /** Elementos por enviar, en el orden en que se crearon. */
    listPending(): OutboxEntry[] {
      return db
        .getAllSync<OutboxRow>("SELECT * FROM outbox WHERE status IN ('PENDING', 'FAILED') ORDER BY created_at, id")
        .map(toEntry);
    },
    countPending(): number {
      return db.getFirstSync<{ total: number }>("SELECT COUNT(*) AS total FROM outbox")?.total ?? 0;
    },
    markFailed(id: string, errorCode: string): void {
      db.runSync("UPDATE outbox SET status = 'FAILED', attempts = attempts + 1, last_error_code = ? WHERE id = ?", [errorCode, id]);
    },
    /** El servidor confirmó la escritura: el elemento sale de la cola. */
    remove(id: string): void {
      db.runSync("DELETE FROM outbox WHERE id = ?", [id]);
    },
  };
}

export function syncStateTable(db: SqlDriver) {
  return {
    /** Última revisión aplicada de un ámbito de un hogar (0 si nunca se ha sincronizado). */
    getRevision(householdId: string, scope: string): number {
      return (
        db.getFirstSync<{ revision: number }>("SELECT revision FROM sync_state WHERE household_id = ? AND scope = ?", [
          householdId,
          scope,
        ])?.revision ?? 0
      );
    },
    setRevision(householdId: string, scope: string, revision: number): void {
      db.runSync(
        `INSERT INTO sync_state (household_id, scope, revision) VALUES (?, ?, ?)
         ON CONFLICT (household_id, scope) DO UPDATE SET revision = excluded.revision`,
        [householdId, scope, revision],
      );
    },
  };
}
