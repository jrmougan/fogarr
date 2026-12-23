import type { ContactRef } from "@fogarr/module-pets/domain/types";
import { ForbiddenError, roleAtLeast, type EntityRef } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { getContacts } from "@/core/contacts";
import type { TenantDb } from "@/core/db";
import type { Actor, HouseholdContext } from "@/core/kernel";
import { invalid, notFound, petNotActive } from "./errors";

/**
 * Desde dónde se escribe sin permisos de nadie: un `HouseholdContext`, el ámbito de un trabajo o la
 * entrega de un evento. Es lo que aceptan las variantes `*From` del núcleo; `db` es la transacción de
 * quien llama.
 */
export interface PetsSource {
  householdId: string;
  db: TenantDb;
  actor: { kind: Actor["kind"]; memberId: string | null };
  now: Date;
}

/** El contexto de un miembro como origen, dentro de su transacción. */
export const sourceOf = (ctx: HouseholdContext, tx: TenantDb): PetsSource => ({
  householdId: ctx.householdId,
  db: tx,
  actor: { kind: ctx.actor.kind, memberId: ctx.member.id },
  now: ctx.now,
});

/** «Hoy» en la zona horaria del hogar. */
export const todayOf = (ctx: HouseholdContext): PlainDate => todayIn(ctx.household.timezone, ctx.now);

export async function timezoneOf(db: TenantDb): Promise<string> {
  return (await db.selectFrom("core_household").select("timezone").executeTakeFirstOrThrow()).timezone;
}

export type PetsEntity = "pet" | "vetVisit" | "medication" | "carePlan" | "vaccination" | "deworming" | "careTask" | "insurancePolicy" | "supply" | "supplyPurchase" | "serviceRecord";
export const refOf = (entityType: PetsEntity, entityId: string): EntityRef => ({ moduleId: "pets", entityType, entityId });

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
// La mascota, bloqueada
//
// ORDEN DE BLOQUEO: contactos → MASCOTA → rutina → sus registros → costes → hogar → series de
// recordatorios. Toda escritura sobre lo de una mascota (y los trabajos y los eventos) empieza por
// `lockPet`: así sus pautas, tomas y recordatorios se calculan sobre algo que nadie más está cambiando.
// Una rutina de todas las mascotas no bloquea ninguna: solo la rutina.

export const petQuery = (db: TenantDb) => db.selectFrom("pets_pet").selectAll();
export type PetRow = Awaited<ReturnType<ReturnType<typeof petQuery>["executeTakeFirstOrThrow"]>>;

/** Como `lockPet`, para un trabajo o un evento: `undefined` si se ha borrado mientras tanto. */
export async function lockIfExists(tx: TenantDb, petId: string): Promise<PetRow | undefined> {
  await tx.selectFrom("core_contact").select("id").orderBy("id").forKeyShare().execute();
  return petQuery(tx).where("id", "=", petId).forUpdate().executeTakeFirst();
}

/**
 * Bloquea la mascota. Antes sujeta los contactos: borrar uno lo bloquea y después vacía su enlace en los
 * registros que lo usan; sin sujetarlos, las dos transacciones se esperarían una a otra.
 */
export async function lockPet(tx: TenantDb, petId: string): Promise<PetRow> {
  const row = await lockIfExists(tx, petId);
  if (!row) throw notFound("Mascota");
  return row;
}

/** ¿Sigue en casa? Una perdida se busca: conserva sus cuidados y sus avisos. */
export const isCurrent = (pet: Pick<PetRow, "status">): boolean => pet.status === "ACTIVE" || pet.status === "LOST";

/** Bloqueada y lista para añadirle cuidados: ni fallecida ni cedida. */
export async function lockCurrentPet(tx: TenantDb, petId: string): Promise<PetRow> {
  const row = await lockPet(tx, petId);
  if (!isCurrent(row)) throw petNotActive();
  return row;
}

/** La mascota de una lectura, sin bloquear; 404 si no es de este hogar. */
export async function readPet(ctx: HouseholdContext, petId: string): Promise<PetRow> {
  const row = await petQuery(ctx.db).where("id", "=", petId).executeTakeFirst();
  if (!row) throw notFound("Mascota");
  return row;
}

/** Destinatarios por defecto de los avisos de una mascota: su responsable o, sin él, todos (vacío). */
export const carersOf = (pet: Pick<PetRow, "primaryCarerMemberId">): string[] => (pet.primaryCarerMemberId === null ? [] : [pet.primaryCarerMemberId]);

// ---------------------------------------------------------------------------------------
// Permisos por registro (apartado 7)

/** Registros de salud: borra el suyo un `MEMBER`; el de otro, `ADMIN`. */
export const canDeleteRecord = (ctx: HouseholdContext, createdByMemberId: string | null): boolean =>
  ctx.can("pets.health.delete") && (roleAtLeast(ctx.member.role, "ADMIN") || createdByMemberId === ctx.member.id);
export function requireDeleteRecord(ctx: HouseholdContext, createdByMemberId: string | null): void {
  if (!canDeleteRecord(ctx, createdByMemberId)) throw new ForbiddenError("Solo puedes borrar lo que has registrado tú");
}
/** Marcas de tomas y de rutinas: deshace la suya cualquiera que pueda marcar; la de otro, `MEMBER` en adelante. */
export const canUndoLog = (ctx: HouseholdContext, permission: "pets.medication.logDose" | "pets.care.log", loggedByMemberId: string | null): boolean =>
  ctx.can(permission) && (roleAtLeast(ctx.member.role, "MEMBER") || loggedByMemberId === ctx.member.id);

// ---------------------------------------------------------------------------------------
// Fechas y cambios

/** Día de algo ya hecho: nunca futuro. «Mañana» solo puede venir de un dispositivo en otra zona, y es hoy. */
export function doneDay(ctx: HouseholdContext, date: PlainDate | undefined, field: string): PlainDate {
  const today = todayOf(ctx);
  if (date === undefined) return today;
  if (date > addToPlainDate(today, { days: 1 })) throw invalid(field, "No se puede registrar en una fecha futura");
  return date > today ? today : date;
}

/** Hora real de una marca: la que envía el dispositivo, nunca posterior a ahora. */
export function doneAt(ctx: HouseholdContext, instant: string | undefined): Date {
  const at = instant === undefined ? ctx.now : new Date(instant);
  return at.getTime() > ctx.now.getTime() ? ctx.now : at;
}

/** Lo que cambia de una fila; vacío, no hay nada que guardar. No vale para columnas de lista ni instantes. */
export const changedFields = <T extends object>(row: { [K in keyof T]: unknown }, wanted: T): Partial<T> =>
  Object.fromEntries(Object.entries(wanted).filter(([key, value]) => value !== undefined && row[key as keyof T] !== value)) as Partial<T>;
