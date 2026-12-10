import type { SqlDriver } from "./driver";

// Capa TIPADA de las tablas del núcleo: cada consulta declara el tipo de su fila y nadie
// fuera de `@/core/db` escribe SQL. La lógica de la cola (reintentos, envío) vive en
// `@/core/outbox`; la de la caché persistida, en `@/core/cache`; la de la sincronización, en
// `@/core/sync` (PENDIENTE, v1).

export type OutboxStatus = "PENDING" | "SENDING" | "FAILED";

/** Qué es una escritura, para enseñarlo: clave i18n y sus parámetros (no viaja al servidor). */
export interface OutboxDisplay {
  key: string;
  values?: Record<string, string | number>;
}

function parseDisplay(raw: string | null): OutboxDisplay | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== "object" || value === null || typeof (value as { key?: unknown }).key !== "string") return null;
    const { key, values } = value as { key: string; values?: unknown };
    return typeof values === "object" && values !== null ? { key, values: values as Record<string, string | number> } : { key };
  } catch {
    return null;
  }
}

export interface OutboxEntry {
  id: string;
  householdId: string;
  /** Procedimiento del contrato, p. ej. "lists.items.create". */
  procedure: string;
  /** Entrada del procedimiento, tal como la define el contrato (sin el fichero). */
  input: unknown;
  /** Clave de idempotencia de ESTA escritura: la misma en todos sus reintentos. */
  idempotencyKey: string;
  /** Copia local del fichero pendiente de subir (en el almacenamiento de la aplicación). */
  attachmentLocalUri: string | null;
  attachmentMimeType: string | null;
  attachmentName: string | null;
  /** Qué hacer cuando el servidor confirma (p. ej. `core.profileImage`); `null` = nada más. */
  purpose: string | null;
  /** Qué es, para «Pendientes» (`null`: se describe por su procedimiento). */
  display: OutboxDisplay | null;
  status: OutboxStatus;
  /** Envíos fallidos (los transitorios y el definitivo). */
  attempts: number;
  /** Código del último fallo (`NETWORK`, `UNSUPPORTED_FILE_TYPE`, `IDEMPOTENCY_KEY_REUSED`…). */
  lastErrorCode: string | null;
  /** Estado HTTP del último fallo; 0 si no hubo respuesta. */
  lastErrorStatus: number | null;
  /** ISO 8601: no se reintenta antes (espera creciente o `Retry-After`). */
  nextAttemptAt: string | null;
  /** Tuvo que esperar: falló de forma pasajera o quedó detrás de otra de su hogar que no salía. */
  waited: boolean;
  createdAt: string;
  updatedAt: string | null;
}

interface OutboxRow {
  id: string;
  household_id: string;
  procedure: string;
  input: string;
  idempotency_key: string;
  attachment_local_uri: string | null;
  attachment_mime_type: string | null;
  attachment_name: string | null;
  purpose: string | null;
  display: string | null;
  status: OutboxStatus;
  attempts: number;
  last_error_code: string | null;
  last_error_status: number | null;
  next_attempt_at: string | null;
  waited: number;
  created_at: string;
  updated_at: string | null;
}

const toEntry = (row: OutboxRow): OutboxEntry => ({
  id: row.id,
  householdId: row.household_id,
  procedure: row.procedure,
  input: JSON.parse(row.input) as unknown,
  idempotencyKey: row.idempotency_key,
  attachmentLocalUri: row.attachment_local_uri,
  attachmentMimeType: row.attachment_mime_type,
  attachmentName: row.attachment_name,
  purpose: row.purpose,
  display: parseDisplay(row.display),
  status: row.status,
  attempts: row.attempts,
  lastErrorCode: row.last_error_code,
  lastErrorStatus: row.last_error_status,
  nextAttemptAt: row.next_attempt_at,
  waited: row.waited === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export type NewOutboxEntry = Pick<OutboxEntry, "id" | "householdId" | "procedure" | "input" | "idempotencyKey" | "createdAt"> &
  Partial<Pick<OutboxEntry, "attachmentLocalUri" | "attachmentMimeType" | "attachmentName" | "purpose" | "display">>;

export interface OutboxCounts {
  pending: number;
  sending: number;
  failed: number;
  /** Todo lo que sigue en la cola: el «N cambios pendientes» de la carcasa. */
  total: number;
}

export type OutboxTable = ReturnType<typeof outboxTable>;

/** Orden de inserción (el `rowid` de SQLite crece con cada alta): dos escrituras del mismo milisegundo no se cruzan. */
const ORDER = "ORDER BY rowid";

export function outboxTable(db: SqlDriver) {
  const attachmentUris = (): string[] =>
    db
      .getAllSync<{ uri: string }>("SELECT attachment_local_uri AS uri FROM outbox WHERE attachment_local_uri IS NOT NULL")
      .map((row) => row.uri);
  return {
    insert(entry: NewOutboxEntry): void {
      db.runSync(
        `INSERT INTO outbox (id, household_id, procedure, input, idempotency_key, attachment_local_uri, attachment_mime_type,
           attachment_name, purpose, display, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.id,
          entry.householdId,
          entry.procedure,
          JSON.stringify(entry.input),
          entry.idempotencyKey,
          entry.attachmentLocalUri ?? null,
          entry.attachmentMimeType ?? null,
          entry.attachmentName ?? null,
          entry.purpose ?? null,
          entry.display ? JSON.stringify(entry.display) : null,
          entry.createdAt,
          entry.createdAt,
        ],
      );
    },
    get(id: string): OutboxEntry | null {
      const row = db.getFirstSync<OutboxRow>("SELECT * FROM outbox WHERE id = ?", [id]);
      return row ? toEntry(row) : null;
    },
    /** Toda la cola, en el orden en que se encoló. */
    list(): OutboxEntry[] {
      return db.getAllSync<OutboxRow>(`SELECT * FROM outbox ${ORDER}`).map(toEntry);
    },
    /** Elementos por enviar o fallidos, en el orden en que se encolaron. */
    listPending(): OutboxEntry[] {
      return db.getAllSync<OutboxRow>(`SELECT * FROM outbox WHERE status IN ('PENDING', 'FAILED') ${ORDER}`).map(toEntry);
    },
    countPending(): number {
      return db.getFirstSync<{ total: number }>("SELECT COUNT(*) AS total FROM outbox")?.total ?? 0;
    },
    counts(): OutboxCounts {
      const rows = db.getAllSync<{ status: OutboxStatus; total: number }>("SELECT status, COUNT(*) AS total FROM outbox GROUP BY status");
      const of = (status: OutboxStatus) => rows.find((row) => row.status === status)?.total ?? 0;
      const counts = { pending: of("PENDING"), sending: of("SENDING"), failed: of("FAILED") };
      return { ...counts, total: counts.pending + counts.sending + counts.failed };
    },
    /** Toma un elemento para enviarlo. `false` si ya no está pendiente (otro lo tomó o se descartó). */
    markSending(id: string, at: string): boolean {
      return db.runSync("UPDATE outbox SET status = 'SENDING', updated_at = ? WHERE id = ? AND status = 'PENDING'", [at, id]).changes === 1;
    },
    /** Fallo pasajero: vuelve a pendiente y no se reintenta antes de `nextAttemptAt`. */
    markRetry(id: string, failure: { code: string; status: number; nextAttemptAt: string; at: string }): void {
      db.runSync(
        `UPDATE outbox SET status = 'PENDING', attempts = attempts + 1, last_error_code = ?, last_error_status = ?,
           next_attempt_at = ?, waited = 1, updated_at = ? WHERE id = ?`,
        [failure.code, failure.status, failure.nextAttemptAt, failure.at, id],
      );
    },
    /** Quedó esperando detrás de otra escritura de su hogar que no salía. */
    markWaited(id: string): void {
      db.runSync("UPDATE outbox SET waited = 1 WHERE id = ? AND waited = 0", [id]);
    },
    /** Fallo definitivo: no se reintenta sola; aparece en «Pendientes». */
    markFailed(id: string, errorCode: string, status: number | null = null, at: string | null = null): void {
      db.runSync(
        `UPDATE outbox SET status = 'FAILED', attempts = attempts + 1, last_error_code = ?, last_error_status = ?,
           next_attempt_at = NULL, updated_at = COALESCE(?, updated_at) WHERE id = ?`,
        [errorCode, status, at, id],
      );
    },
    /** «Reintentar» desde «Pendientes»: vuelve a pendiente ya (con otra clave si se pide). */
    resetForRetry(id: string, change: { at: string; idempotencyKey?: string }): boolean {
      return (
        db.runSync(
          `UPDATE outbox SET status = 'PENDING', next_attempt_at = NULL, idempotency_key = COALESCE(?, idempotency_key),
             updated_at = ? WHERE id = ? AND status <> 'SENDING'`,
          [change.idempotencyKey ?? null, change.at, id],
        ).changes === 1
      );
    },
    /** Al arrancar: lo que quedó «enviando» (proceso cerrado a medias) vuelve a pendiente, con su misma clave. */
    releaseSending(at: string): number {
      return db.runSync("UPDATE outbox SET status = 'PENDING', updated_at = ? WHERE status = 'SENDING'", [at]).changes;
    },
    /** El servidor confirmó la escritura (o se descartó): el elemento sale de la cola. */
    remove(id: string): void {
      db.runSync("DELETE FROM outbox WHERE id = ?", [id]);
    },
    /** Ficheros locales que la cola aún necesita. */
    attachmentUris,
    /** Vacía la cola entera (revocación). Devuelve los ficheros locales que quedan huérfanos. */
    clear(): string[] {
      let uris: string[] = [];
      db.withTransactionSync(() => {
        uris = attachmentUris();
        db.runSync("DELETE FROM outbox");
      });
      return uris;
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

/** Caché de consultas persistida (`@/core/cache`): texto JSON por clave. */
export function queryCacheTable(db: SqlDriver) {
  return {
    get(key: string): { value: string; updatedAt: string } | null {
      const row = db.getFirstSync<{ value: string; updated_at: string }>("SELECT value, updated_at FROM query_cache WHERE key = ?", [key]);
      return row ? { value: row.value, updatedAt: row.updated_at } : null;
    },
    set(key: string, value: string, at: string): void {
      db.runSync(
        `INSERT INTO query_cache (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [key, value, at],
      );
    },
    remove(key: string): void {
      db.runSync("DELETE FROM query_cache WHERE key = ?", [key]);
    },
  };
}

export type QueryCacheTable = ReturnType<typeof queryCacheTable>;
