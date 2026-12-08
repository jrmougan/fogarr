import type { SqlDriver } from "./driver";

/** Migración local numerada (`migrations/NNN-<nombre>.ts`). */
export interface LocalMigration {
  /** Número de orden: 1, 2, 3… Coincide con el prefijo del fichero. */
  version: number;
  name: string;
  up(db: SqlDriver): void;
}

export function currentVersion(db: SqlDriver): number {
  return db.getFirstSync<{ user_version: number }>("PRAGMA user_version")?.user_version ?? 0;
}

/**
 * Aplica en orden las migraciones pendientes y registra la versión con
 * `PRAGMA user_version` (04-convenciones.md, apartado 5, regla 13). Cada migración va en
 * su propia transacción: si falla, la base queda en la versión anterior.
 * Devuelve las versiones aplicadas.
 */
export function migrate(db: SqlDriver, migrations: readonly LocalMigration[]): number[] {
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  ordered.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(`Migraciones locales: se esperaba la ${index + 1} y se encontró la ${migration.version} (${migration.name})`);
    }
  });
  const from = currentVersion(db);
  const latest = ordered.length;
  if (from > latest) {
    // La base la creó una versión más nueva de la aplicación: no se toca.
    throw new Error(`La base de datos local es de una versión más nueva (${from}) que esta aplicación (${latest})`);
  }
  const applied: number[] = [];
  for (const migration of ordered.slice(from)) {
    db.withTransactionSync(() => {
      migration.up(db);
      // PRAGMA no admite parámetros; `version` es un entero comprobado arriba.
      db.execSync(`PRAGMA user_version = ${migration.version}`);
    });
    applied.push(migration.version);
  }
  return applied;
}
