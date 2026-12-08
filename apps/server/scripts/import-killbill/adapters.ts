// Adaptadores reales del importador: origen MySQL (killbill) y destino PostgreSQL (fogarr).
import { getRootDb } from "@/core/db/root";
import type { ImportSource, ImportTarget, SourceSnapshot } from "./types";

/** Tablas de killbill que entran en la huella del origen. */
const SOURCE_TABLES = [
  "Couple",
  "User",
  "Membership",
  "Category",
  "Expense",
  "Split",
  "ReceiptLineItem",
  "Settlement",
  "Budget",
  "RecurringSeries",
  "Tag",
  "ExpenseTag",
  "ShoppingList",
  "ShoppingListItem",
];

/**
 * Origen MySQL de solo lectura con instantánea coherente (fase 0).
 *
 * TODO(import): comprobar que `lastMigration` es una versión conocida (código 3 si no),
 * filtrar por `onlyHouseholds` y leer el resto de tablas y columnas del apartado 4.
 * NO PROBADO contra un MySQL real: falta el test de integración con volcado de ejemplo.
 */
export async function createMysqlSource(url: string): Promise<ImportSource> {
  // `mysql2` solo hace falta para esta orden: la imagen normal del servidor no lo incluye
  // (docker/Dockerfile, objetivo `importer`).
  const mysql = await import("mysql2/promise").catch(() => {
    throw new Error(
      "Esta imagen no incluye el cliente de MySQL. Ejecuta la importación con la imagen de importación " +
        "(docker build --target importer -f docker/Dockerfile -t fogarr:importer .).",
    );
  });
  const connection = await mysql.createConnection({ uri: url, dateStrings: true });
  return {
    async read(): Promise<SourceSnapshot> {
      await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
      const rows = async <T>(sql: string) => (await connection.query(sql))[0] as T[];

      const [migration] = await rows<{ migration_name: string }>(
        "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1",
      );
      const counts: Record<string, number> = {};
      for (const table of SOURCE_TABLES) {
        const [row] = await rows<{ total: number }>(`SELECT COUNT(*) AS total FROM \`${table}\``);
        counts[table] = Number(row?.total ?? 0);
      }
      const users = await rows<{ id: string }>("SELECT id FROM `User`");
      const expenses = await rows<SourceSnapshot["expenses"][number]>(
        "SELECT id, amount, currency, minorUnit, coupleId, paidById FROM `Expense`",
      );
      const splits = await rows<SourceSnapshot["splits"][number]>("SELECT id, expenseId, userId, amount FROM `Split`");
      return {
        lastMigration: migration?.migration_name ?? "",
        counts,
        userIds: users.map((user) => user.id),
        expenses: expenses.map((expense) => ({ ...expense, amount: Number(expense.amount) })),
        splits: splits.map((split) => ({ ...split, amount: Number(split.amount) })),
      };
    },
    async close() {
      await connection.end();
    },
  };
}

const STATE_KEY = "import.killbill";
class Rollback extends Error {}

/**
 * Destino PostgreSQL con el cliente sin acotar (permitido en `apps/server/scripts/**`).
 * No pasa por `emit` ni por `recordChange`: la importación no tiene efectos secundarios.
 *
 * TODO(import): `load` (upsert por id, en el orden de la fase 3) y `verify` (apartado 8.6).
 * Mientras tanto `verify` FALLA a propósito si hay algo que cargar, para que nadie dé por
 * buena una importación que no ha escrito nada.
 */
export function createPrismaTarget(): ImportTarget {
  const db = getRootDb();
  const readState = async () => {
    const row = await db.instanceSetting.findUnique({ where: { key: STATE_KEY } });
    return (row?.value ?? {}) as Record<string, unknown>;
  };
  return {
    async isSealed() {
      return (await readState())["sealed"] === true;
    },
    async withTransaction(work) {
      let value: unknown;
      try {
        await db.$transaction(async (tx) => {
          const result = await work({
            async load() {
              return { created: {}, updated: {} };
            },
            async verify(snapshot) {
              const pending = Object.values(snapshot.counts).reduce((total, count) => total + count, 0);
              return {
                ok: pending === 0,
                checks: [
                  {
                    code: "V-0",
                    ok: pending === 0,
                    detail: pending === 0 ? "origen vacío" : `carga no implementada: ${pending} filas de origen sin migrar`,
                  },
                ],
              };
            },
            async recordState(state) {
              const json = JSON.parse(JSON.stringify(state)) as object;
              await tx.instanceSetting.upsert({
                where: { key: STATE_KEY },
                create: { key: STATE_KEY, value: json },
                update: { value: json },
              });
            },
          });
          value = result.value;
          if (!result.commit) throw new Rollback();
        });
      } catch (error) {
        if (!(error instanceof Rollback)) throw error;
      }
      return value as never;
    },
    async seal() {
      const state = { ...(await readState()), sealed: true, sealedAt: new Date().toISOString() };
      await db.instanceSetting.upsert({
        where: { key: STATE_KEY },
        create: { key: STATE_KEY, value: state },
        update: { value: state },
      });
    },
  };
}
