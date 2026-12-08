/** Valor que SQLite admite como parámetro o devuelve en una columna. */
export type SqlValue = string | number | null;

/**
 * Lo mínimo que la capa tipada necesita de una base SQLite. Coincide con la API síncrona
 * de `expo-sqlite` (`SQLiteDatabase`); las pruebas la implementan con `node:sqlite`.
 * Nadie fuera de `@/core/db` ejecuta SQL: los módulos usan las funciones tipadas.
 */
export interface SqlDriver {
  execSync(sql: string): void;
  runSync(sql: string, params?: SqlValue[]): { changes: number };
  getAllSync<Row>(sql: string, params?: SqlValue[]): Row[];
  getFirstSync<Row>(sql: string, params?: SqlValue[]): Row | null;
  withTransactionSync(task: () => void): void;
}
