import type { EntityRef } from "@fogarr/core/kernel";
import { sql } from "kysely";
import type { TenantDb } from "@/core/db";
import { SyncError, syncProviderOf } from "./config";

// Registro de cambios para la sincronización (RF-NUC-161; 05-clientes-y-api.md, apartado 6.3).
//
// EL ORDEN. Un lector guarda como cursor la última revisión que ha recibido y no vuelve a mirar
// por debajo: una revisión que se confirmase tarde, por debajo de un cursor ya entregado, se
// perdería para siempre. No puede pasar porque la revisión se reserva con un UPDATE de la fila
// del hogar, que la bloquea HASTA QUE LA TRANSACCIÓN TERMINA: quien va a tomar la 8 espera a que
// la 7 se confirme o se deshaga. (Una secuencia de PostgreSQL no serviría: no se bloquea.)
//
// LA CONTENCIÓN. Ese bloqueo pone en fila las escrituras sincronizables de un mismo hogar, así
// que se toma lo más tarde posible: `recordChanges` va DESPUÉS de todas las escrituras y de
// todos los bloqueos de la transacción, una sola vez y con todos los cambios juntos. Así,
// además, nadie espera otro bloqueo teniendo ya el del hogar, y no hay interbloqueos.

export type SyncOp = "UPSERT" | "DELETE";

export interface SyncRecord {
  /** `moduleId` es el ámbito. */
  ref: EntityRef;
  op: SyncOp;
  /**
   * Miembros a los que se entrega; `null` (por defecto), a todo el hogar. Para una entidad que
   * no ve todo el hogar, hay que incluir a quienes la veían ANTES y a quienes la ven DESPUÉS del
   * cambio (`unionAudience`): los que han dejado de verla reciben una retirada. A los demás no
   * les llega nada, ni siquiera el identificador.
   */
  audience?: readonly string[] | null;
}

/** A quién llega un cambio que una entidad vive entre dos situaciones de visibilidad. */
export function unionAudience(before: readonly string[] | null, after: readonly string[] | null): readonly string[] | null {
  if (before === null || after === null) return null;
  return [...new Set([...before, ...after])];
}

/** Filas por sentencia: muy por debajo del máximo de parámetros de PostgreSQL. */
const INSERT_CHUNK = 1_000;

/**
 * Anota los cambios de una escritura, DENTRO de su transacción y como último paso (ver arriba):
 *
 *   await ctx.db.transaction(async (tx) => {
 *     await tx.updateTable("lists_item").set(…).execute();
 *     await recordChanges(tx, ctx, [{ ref, op: "UPSERT" }]);
 *     await emit(ctx, …, { tx });
 *   });
 *
 * `source` es el contexto de la petición, el de un trabajo de hogar o la entrega de un evento:
 * solo hace falta el instante. Cada cambio recibe su propia revisión, en el orden dado.
 */
export async function recordChanges(tx: TenantDb, source: { now: Date }, records: readonly SyncRecord[]): Promise<void> {
  if (records.length === 0) return;
  for (const scope of new Set(records.map((record) => record.ref.moduleId))) {
    const provider = await syncProviderOf(scope);
    if (!provider) throw new SyncError(`${scope}: no es un ámbito de sincronización (el módulo no aporta providers.sync)`);
    for (const { ref } of records) {
      if (ref.moduleId === scope && !Object.hasOwn(provider.entities, ref.entityType)) {
        throw new SyncError(`${scope}: «${ref.entityType}» no es un tipo de entidad sincronizable`);
      }
    }
  }
  const last = await tx.allocateSyncRevisions(records.length);
  const first = last - records.length + 1;
  for (let start = 0; start < records.length; start += INSERT_CHUNK) {
    await tx
      .insertInto("core_sync_change")
      .values(
        records.slice(start, start + INSERT_CHUNK).map((record, index) => ({
          revision: first + start + index,
          scope: record.ref.moduleId,
          entityType: record.ref.entityType,
          entityId: record.ref.entityId,
          op: record.op,
          audience: record.audience ? [...record.audience] : sql<string[] | null>`null::text[]`,
          createdAt: source.now,
        })),
      )
      .execute();
  }
}

/** Un solo cambio. Con varios en la misma transacción, `recordChanges`: un único bloqueo. */
export function recordChange(
  tx: TenantDb,
  source: { now: Date },
  ref: EntityRef,
  op: SyncOp,
  options: { audience?: readonly string[] | null } = {},
): Promise<void> {
  return recordChanges(tx, source, [{ ref, op, audience: options.audience ?? null }]);
}
