import type { ContactRef } from "@fogarr/module-vehicles/domain/types";
import { todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { ForbiddenError, roleAtLeast, type EntityRef } from "@fogarr/core/kernel";
import { getContacts } from "@/core/contacts";
import type { TenantDb } from "@/core/db";
import type { Actor, HouseholdContext } from "@/core/kernel";
import { notFound, sectionDisabled, vehicleArchived } from "./errors";

/**
 * Desde dónde se escribe sin permisos de nadie: un `HouseholdContext`, el ámbito de un trabajo o la
 * entrega de un evento. Es lo que aceptan las variantes `*From` del núcleo; `db` es la transacción de
 * quien llama.
 */
export interface VehiclesSource {
  householdId: string;
  db: TenantDb;
  actor: { kind: Actor["kind"]; memberId: string | null };
  now: Date;
}

/** El contexto de un miembro como origen, dentro de su transacción. */
export const sourceOf = (ctx: HouseholdContext, tx: TenantDb): VehiclesSource => ({
  householdId: ctx.householdId,
  db: tx,
  actor: { kind: ctx.actor.kind, memberId: ctx.member.id },
  now: ctx.now,
});

/** «Hoy» en la zona horaria del hogar. */
export const todayOf = (ctx: HouseholdContext): PlainDate => todayIn(ctx.household.timezone, ctx.now);

export type VehiclesEntity = "vehicle" | "odometer" | "refuel" | "servicePlan" | "serviceRecord" | "inspection" | "insurancePolicy" | "issue" | "taxPayment" | "fine" | "otherCost";
export const refOf = (entityType: VehiclesEntity, entityId: string): EntityRef => ({ moduleId: "vehicles", entityType, entityId });

/** Contactos enlazados de un listado, en UNA consulta. Vacío sin `core.contact.read`. */
export async function contactRefs(ctx: HouseholdContext, ids: ReadonlyArray<string | null>): Promise<(id: string | null) => ContactRef | null> {
  const found = await getContacts(ctx, ids.filter((id): id is string => id !== null));
  return (id) => {
    const contact = id === null ? undefined : found.get(id);
    return contact
      ? { id: contact.id, name: contact.name, phone: contact.phone, phoneAlt: contact.phoneAlt, emergencyPhone: contact.emergencyPhone, archived: contact.archivedAt !== null }
      : null;
  };
}

// ---------------------------------------------------------------------------------------
// El vehículo, bloqueado
//
// ORDEN DE BLOQUEO: contactos → VEHÍCULO → sus registros → costes → hogar → series de recordatorios.
// Toda escritura sobre un vehículo (y el trabajo diario) empieza por `lockVehicle`: así sus lecturas,
// planes y recordatorios se calculan siempre sobre algo que nadie más está cambiando.

export const vehicleQuery = (db: TenantDb) => db.selectFrom("vehicles_vehicle").selectAll();
export type VehicleRow = Awaited<ReturnType<ReturnType<typeof vehicleQuery>["executeTakeFirstOrThrow"]>>;

/** Como `lockVehicle`, para un trabajo que recorre varios: `undefined` si se ha borrado mientras tanto. */
export async function lockIfExists(tx: TenantDb, vehicleId: string): Promise<VehicleRow | undefined> {
  await tx.selectFrom("core_contact").select("id").orderBy("id").forKeyShare().execute();
  return vehicleQuery(tx).where("id", "=", vehicleId).forUpdate().executeTakeFirst();
}

/**
 * Bloquea el vehículo. Antes sujeta los contactos: borrar uno lo bloquea y después vacía su enlace en
 * los registros que lo usan; sin sujetarlos, las dos transacciones se esperarían una a otra.
 */
export async function lockVehicle(tx: TenantDb, vehicleId: string): Promise<VehicleRow> {
  const row = await lockIfExists(tx, vehicleId);
  if (!row) throw notFound("Vehículo");
  return row;
}

export type Section = "tracksOdometer" | "tracksEnergy" | "hasInspection" | "hasInsurance" | "hasTax";

/** Bloqueado y listo para apuntar algo: sin archivar y, con `section`, llevando ese dato. */
export async function writableVehicle(tx: TenantDb, vehicleId: string, section?: Section): Promise<VehicleRow> {
  const row = await lockVehicle(tx, vehicleId);
  if (row.archivedAt !== null) throw vehicleArchived();
  if (section !== undefined && !row[section]) throw sectionDisabled();
  return row;
}

/** El vehículo de una lectura, sin bloquear; 404 si no es de este hogar. */
export async function readVehicle(ctx: HouseholdContext, vehicleId: string): Promise<VehicleRow> {
  const row = await vehicleQuery(ctx.db).where("id", "=", vehicleId).executeTakeFirst();
  if (!row) throw notFound("Vehículo");
  return row;
}

// ---------------------------------------------------------------------------------------
// Permisos por registro (apartado 7)

type Owned = { createdByMemberId: string | null };
/** Repostajes, lecturas y averías: los propios con `manageOwn`; los de otros, con `manage`. */
export const canManageLog = (ctx: HouseholdContext, row: Owned): boolean =>
  ctx.can("vehicles.log.manage") || (ctx.can("vehicles.log.manageOwn") && row.createdByMemberId === ctx.member.id);
export function requireManageLog(ctx: HouseholdContext, row: Owned): void {
  if (!canManageLog(ctx, row)) throw new ForbiddenError("Solo puedes cambiar lo que has apuntado tú");
}
/** Planes, intervenciones, ITV, pólizas, impuestos, multas y otros costes: borra el suyo un `MEMBER`; el de otro, `ADMIN`. */
export const canDeleteRecord = (ctx: HouseholdContext, row: Owned): boolean => 
  ctx.can("vehicles.record.delete") && (roleAtLeast(ctx.member.role, "ADMIN") || row.createdByMemberId === ctx.member.id);
export function requireDeleteRecord(ctx: HouseholdContext, row: Owned): void {
  if (!canDeleteRecord(ctx, row)) throw new ForbiddenError("Solo puedes borrar lo que has registrado tú");
}
export const canUpdateRecord = (ctx: HouseholdContext): boolean => ctx.can("vehicles.record.update");
