import { sql } from "kysely";
import { getPool } from "@/core/db/root";
import { holdInTransaction } from "./integration";

/** Nadie puede leer las cuentas hasta `release()`: quien responda entretanto no ha dependido de ellas. */
export const holdAccounts = () => holdInTransaction((trx) => sql`lock table core_user in access exclusive mode`.execute(trx));

/** Filas enteras de la cola de un trabajo, como texto: para comprobar qué NO se guarda. */
export async function queuedJobRows(name: string): Promise<string[]> {
  const { rows } = await getPool().query<{ row: string }>("SELECT to_jsonb(j)::text AS row FROM pgboss.job j WHERE name = $1", [name]);
  return rows.map(({ row }) => row);
}
