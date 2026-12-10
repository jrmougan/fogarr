import type { LocalMigration } from "../migrate";

/**
 * Caché de consultas persistida (nivel `cache`, 05-clientes-y-api.md, apartados 6.1 y 6.2):
 * lo último que se leyó de la API, para verlo sin conexión. Desechable: borrarla solo obliga
 * a volver a leer. Una fila por clave (hoy, una sola: la caché entera de TanStack Query).
 */
export const migration004: LocalMigration = {
  version: 4,
  name: "query-cache",
  up(db) {
    db.execSync(`
      CREATE TABLE query_cache (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  },
};
