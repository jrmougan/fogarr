import { entityRefKey, type EntityRef } from "@fogarr/core/kernel";
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { AttachmentRole } from "@fogarr/core/lib/attachments";
import { listForMany, unlink } from "@/core/attachments";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { upsertFrom, type ReminderInput } from "@/core/reminders";
import { refOf, todayOf, type VehicleRow, type VehiclesSource } from "./common";
import { invalid } from "./errors";
import { itvKey, REMINDER } from "./refresh";

// Lo común de planes, intervenciones, inspecciones y pólizas.

/** Lo que decide al borrar un registro con coste, ya validado (en la URL viaja como texto). */
export interface RemoveOptions {
  deleteExpense?: boolean | undefined;
}

/** Día de algo ya hecho: nunca futuro. «Mañana» solo puede venir de un dispositivo en otra zona, y es hoy. */
export function doneDay(ctx: HouseholdContext, date: PlainDate | undefined, field: string): PlainDate {
  const today = todayOf(ctx);
  if (date === undefined) return today;
  if (date > addToPlainDate(today, { days: 1 })) throw invalid(field, "No se puede registrar en una fecha futura");
  return date > today ? today : date;
}

/** Lo que cambia de una fila; vacío, no hay nada que guardar. */
export const changedFields = <T extends object>(row: { [K in keyof T]: unknown }, wanted: T): Partial<T> =>
  Object.fromEntries(Object.entries(wanted).filter(([key, value]) => row[key as keyof T] !== value)) as Partial<T>;

/** Identificadores de los adjuntos de un papel, por registro, en una consulta. */
export async function attachmentIdsOf(ctx: HouseholdContext, refs: readonly EntityRef[], role: AttachmentRole): Promise<(ref: EntityRef) => string[]> {
  const found = await listForMany(ctx, refs, role);
  return (ref) => (found.get(entityRefKey(ref)) ?? []).map((attachment) => attachment.id);
}

/** Suelta los adjuntos de un registro que se borra: sin otro enlace, los recoge la purga. */
export async function unlinkAll(ctx: HouseholdContext, tx: TenantDb, ref: EntityRef): Promise<void> {
  const inTx = { ...ctx, db: tx };
  const ids = new Set(((await listForMany(inTx, [ref])).get(entityRefKey(ref)) ?? []).map((attachment) => attachment.id));
  for (const id of ids) await unlink(inTx, id, ref);
}

/**
 * Vuelve a hacer falta algo cuyo recordatorio ya se cerró: se corrigió o se borró el registro que lo
 * daba por hecho. El núcleo no resucita uno cerrado con la misma fecha, así que se declara con otra y
 * `refreshVehicle`, que va siempre después, le pone la suya.
 */
export async function revive(source: VehiclesSource, input: ReminderInput & { dueDate: PlainDate }): Promise<void> {
  const closed = await source.db.selectFrom("core_reminder").select("id").where("dedupeKey", "=", input.dedupeKey).where("status", "in", ["DONE", "SKIPPED"]).where("dueDate", "=", input.dueDate).executeTakeFirst();
  if (closed) await upsertFrom(source, { ...input, dueDate: addToPlainDate(input.dueDate, { days: 1 }) });
}

/** El aviso de una próxima ITV que alguien vuelve a poner. El texto definitivo lo pone `refreshVehicle`. */
export const reviveInspection = (source: VehiclesSource, vehicle: Pick<VehicleRow, "id" | "name">, date: PlainDate): Promise<void> =>
  revive(source, { ref: refOf("vehicle", vehicle.id), kind: REMINDER.itv, dedupeKey: itvKey(vehicle.id, date), titleKey: "vehicles.reminder.itv.GENERIC", titleParams: { vehicle: vehicle.name }, dueDate: date });
