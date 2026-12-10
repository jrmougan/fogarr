import type { LocalMigration } from "../migrate";

/**
 * Cola de escrituras: qué es cada escritura, para «Pendientes» («Añadir «Leche»»). La aporta
 * quien encola (clave i18n y parámetros, en JSON); no viaja al servidor. Solo AÑADE una
 * columna (la tabla `outbox` nunca se borra ni se reescribe con elementos pendientes).
 */
export const migration003: LocalMigration = {
  version: 3,
  name: "outbox-display",
  up(db) {
    db.execSync("ALTER TABLE outbox ADD COLUMN display TEXT;");
  },
};
