import type { LocalMigration } from "../migrate";

/**
 * Cola de escrituras (RF-NUC-162): lo que necesitan los reintentos, la subida de adjuntos y
 * la pantalla «Pendientes». Solo AÑADE columnas (la tabla `outbox` nunca se borra ni se
 * reescribe con elementos pendientes).
 *
 * - `next_attempt_at`: no antes de este instante (espera creciente o `Retry-After`).
 * - `last_error_status`: estado HTTP del último fallo (0 sin respuesta).
 * - `purpose`: qué hacer cuando el servidor confirma la subida (p. ej. `core.profileImage`).
 * - `attachment_mime_type`, `attachment_name`: del fichero local pendiente de subir.
 * - `updated_at`: último cambio de estado (se enseña en «Pendientes»).
 */
export const migration002: LocalMigration = {
  version: 2,
  name: "outbox-retries",
  up(db) {
    db.execSync(`
      ALTER TABLE outbox ADD COLUMN next_attempt_at TEXT;
      ALTER TABLE outbox ADD COLUMN last_error_status INTEGER;
      ALTER TABLE outbox ADD COLUMN purpose TEXT;
      ALTER TABLE outbox ADD COLUMN attachment_mime_type TEXT;
      ALTER TABLE outbox ADD COLUMN attachment_name TEXT;
      ALTER TABLE outbox ADD COLUMN updated_at TEXT;
    `);
  },
};
