import type { Transaction, Updateable } from "kysely";
import { NotFoundError, type HouseholdStatus, type HouseholdType } from "@fogarr/core/kernel";
import { tenantDb, type DB, type TenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import type { HouseholdContext } from "@/core/kernel";

/** Columnas de `core_household` que un servicio del núcleo puede cambiar. */
export type HouseholdPatch = Pick<Updateable<DB["core_household"]>, "name" | "type" | "timezone" | "locale" | "icon" | "status" | "archivedAt" | "lastArchivedAt" | "lastReopenedAt">;

/** Transacción de un hogar: sus tablas con el cliente acotado y su fila de `core_household`. */
export interface HouseholdTx {
  /** Cliente acotado al hogar, dentro de la MISMA transacción. */
  db: TenantDb;
  /**
   * Bloquea la fila del hogar (`SELECT … FOR UPDATE`) y la devuelve como está AHORA. Quien
   * cuenta miembros o propietarios antes de escribir la llama primero: dos peticiones
   * simultáneas sobre el mismo hogar se ejecutan una detrás de otra (RF-NUC-31, RF-NUC-35). 404 si
   * se ha borrado o cerrado para borrarse mientras tanto (RF-NUC-28).
   */
  lock(): Promise<{ status: HouseholdStatus; type: HouseholdType; archivedAt: Date | null }>;
  /** Actualiza la fila del hogar (y su `updatedAt`). */
  update(patch: HouseholdPatch): Promise<void>;
  /**
   * La MISMA transacción, sin acotar: solo para tablas globales del núcleo que cambian con el
   * hogar (las claves de API de quien causa baja, RF-NUC-39). Nunca para tablas de hogar.
   */
  global: Transaction<DB>;
}

/**
 * ÚNICO punto en el que se escribe la fila de `core_household` de un hogar ya existente.
 * `ctx.db` no puede: para el cliente acotado esa tabla es de solo lectura
 * (03-tenancy-y-seguridad.md, apartado 4), así que aquí se usa el Kysely sin acotar con el
 * `id` del contexto escrito a mano en cada consulta. Todo lo demás va por `tx.db`.
 */
export async function inHouseholdTransaction<T>(ctx: HouseholdContext, run: (tx: HouseholdTx) => Promise<T>): Promise<T> {
  const id = ctx.householdId;
  return getRootDb()
    .transaction()
    .execute((trx) =>
      run({
        db: tenantDb(trx, id),
        global: trx,
        lock: () => trx.selectFrom("core_household").select(["status", "type", "archivedAt"]).where("id", "=", id).where("removalDueAt", "is", null).forUpdate().executeTakeFirstOrThrow(() => new NotFoundError("Hogar no encontrado")),
        update: async (patch) => {
          await trx.updateTable("core_household").set({ ...patch, updatedAt: ctx.now }).where("id", "=", id).execute();
        },
      }),
    );
}

/** ¿Es una zona horaria IANA que este servidor conoce? */
export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
