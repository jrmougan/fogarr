import type { EntityRef } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { jsonb, type TenantDb } from "@/core/db";
import type { Actor } from "@/core/kernel";

/**
 * Valor de un parámetro del resumen. Los nombres NO se guardan: un miembro se guarda por su
 * identificador (`{ member }`) y un texto traducible por su clave (`{ i18n, params? }`); los dos se
 * resuelven al leer, en el idioma del lector y con el nombre que el miembro tenga entonces
 * (un miembro anonimizado deja de aparecer con su nombre también en el historial).
 */
export type SummaryParam = string | number | { i18n: string; params?: Record<string, string | number> } | { member: string };

export type ActivityChanges = Record<string, { from: unknown; to: unknown }>;

export interface ActivityRecord {
  event: string;
  actor: { kind: Actor["kind"]; memberId: string | null };
  ref?: EntityRef | undefined;
  summaryKey: string;
  summaryParams?: Record<string, SummaryParam> | undefined;
  changes?: ActivityChanges | undefined;
  now: Date;
}

/**
 * Inserta una entrada en `core_activity`. SOLO la llama el bus de eventos (`@/core/events`),
 * dentro de la transacción de la escritura que emite el evento: ningún servicio ni módulo
 * la llama a mano (docs/spec/01-nucleo.md, RF-NUC-110). No se exporta desde `@/core/events`.
 */
export async function recordActivity(db: TenantDb, record: ActivityRecord): Promise<string> {
  const id = createId();
  // La cronología se ordena por (`createdAt`, `id`) y el `id` es aleatorio: dos eventos de la
  // misma transacción comparten `now`, así que cada entrada se sella al menos 1 ms después de
  // la última del hogar. Así el historial conserva el orden en que se emitieron.
  const last = await db.selectFrom("core_activity").select("createdAt").orderBy("createdAt", "desc").limit(1).executeTakeFirst();
  const createdAt = last && last.createdAt.getTime() >= record.now.getTime() ? new Date(last.createdAt.getTime() + 1) : record.now;
  await db
    .insertInto("core_activity")
    .values({
      id,
      actorMemberId: record.actor.memberId,
      actorKind: record.actor.kind,
      event: record.event,
      refModule: record.ref?.moduleId ?? null,
      refType: record.ref?.entityType ?? null,
      refId: record.ref?.entityId ?? null,
      summaryKey: record.summaryKey,
      summaryParams: jsonb(record.summaryParams ?? {}),
      changes: record.changes ? jsonb(record.changes) : null,
      createdAt,
    })
    .execute();
  return id;
}
