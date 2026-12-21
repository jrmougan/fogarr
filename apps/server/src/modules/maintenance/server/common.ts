import type { ContactRef } from "@fogarr/module-maintenance/domain/types";
import { todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { getContacts } from "@/core/contacts";
import type { TenantDb } from "@/core/db";
import type { Actor, HouseholdContext } from "@/core/kernel";

/**
 * Desde dónde se escribe sin permisos de nadie: un `HouseholdContext`, el ámbito de un trabajo o
 * la entrega de un evento. Es lo que aceptan las variantes `*From` del núcleo; `db` es la
 * transacción de quien llama.
 */
export interface MaintenanceSource {
  householdId: string;
  db: TenantDb;
  actor: { kind: Actor["kind"]; memberId: string | null };
  now: Date;
}

/** El contexto de un miembro como origen, dentro de su transacción. */
export const sourceOf = (ctx: HouseholdContext, tx: TenantDb): MaintenanceSource => ({
  householdId: ctx.householdId,
  db: tx,
  actor: { kind: ctx.actor.kind, memberId: ctx.member.id },
  now: ctx.now,
});

/**
 * Lo PRIMERO de toda transacción que va a bloquear varias filas del módulo. Borrar un contacto lo
 * bloquea y después vacía su enlace en todas las filas que lo usan, en cualquier orden: sin sujetarlos
 * antes, las dos transacciones se esperan una a otra. `FOR KEY SHARE` solo choca con ese borrado.
 */
export async function holdContacts(tx: TenantDb): Promise<void> {
  await tx.selectFrom("core_contact").select("id").orderBy("id").forKeyShare().execute();
}

/** «Hoy» en la zona horaria del hogar. */
export const todayOf = (ctx: HouseholdContext): PlainDate => todayIn(ctx.household.timezone, ctx.now);

export const canReadCosts = (ctx: HouseholdContext): boolean => ctx.can("maintenance.intervention.readCosts");

/** Contactos enlazados de un listado, en UNA consulta. Vacío sin `core.contact.read`. */
export async function contactRefs(ctx: HouseholdContext, ids: ReadonlyArray<string | null>): Promise<(id: string | null) => ContactRef | null> {
  const found = await getContacts(ctx, ids.filter((id): id is string => id !== null));
  return (id) => {
    const contact = id === null ? undefined : found.get(id);
    return contact ? { id: contact.id, name: contact.name, kinds: contact.kinds, phone: contact.phone, archived: contact.archivedAt !== null } : null;
  };
}
