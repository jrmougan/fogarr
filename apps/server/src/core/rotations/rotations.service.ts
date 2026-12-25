import type { EntityRef, ModuleId } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { todayIn } from "@fogarr/core/lib/dates";
import { assigneeFor, type RotationMode } from "@fogarr/core/lib/rotation";
import type { TenantDb } from "@/core/db";
import { isSeenBy } from "@/core/entity-visibility";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import {
  assertRemindable,
  assertRotationFields,
  deleteRotation,
  eligibilityOf,
  householdTimezone,
  insertRotation,
  loadRotation,
  loadRotations,
  lockSeries,
  reassignRotationReminders,
  requireModuleAccess,
  updateRotation,
  type ReminderSource,
  type RotationFields,
  type RotationRecord,
} from "@/core/reminders";

// Turnos de las entidades de un módulo (docs/spec/01-nucleo.md, RF-NUC-168;
// 02-arquitectura-modular.md, apartado 6.14). Una rotación por entidad: el módulo la declara con
// `upsertRotation` y pasa su `id` a `reminders.upsert` (`rotationId`); el núcleo pone como único
// asignado a quien le toca y mueve el turno al completar u omitir. Las filas las escribe
// `@/core/reminders` (`rotation-store.ts`); aquí solo se decide qué y con qué permiso.
//
// Quien llama ya ha comprobado SU permiso de escritura sobre la entidad (RF-NUC-168 h).

/** Lo que declara un módulo. `currentMemberId` (`OCCURRENCE`): por defecto, quien ya lo tenía o el primero. */
export interface RotationInput {
  mode: RotationMode;
  /** En orden, sin repetir; miembros activos del hogar (si no, 422). */
  memberIds: readonly string[];
  /** Obligatoria en `DAY` y `WEEK`. */
  anchorDate?: PlainDate | undefined;
  currentMemberId?: string | undefined;
}

/** Una rotación tal como la ve un módulo. */
export interface Rotation {
  id: string;
  ref: EntityRef;
  mode: RotationMode;
  /** En orden. */
  memberIds: string[];
  anchorDate: PlainDate | null;
  /** `OCCURRENCE`: a quién le toca ahora; `null` en `DAY` y `WEEK`. */
  currentMemberId: string | null;
  /** A quién le toca hoy en la zona del hogar, saltando a quien no puede tenerlo; `null` si a nadie. */
  todayMemberId: string | null;
}

export interface RotationOptions {
  /** Cliente de la transacción de quien escribe la entidad: si se deshace, el turno también. */
  tx?: TenantDb | undefined;
}

const sourceOf = (ctx: HouseholdContext, options: RotationOptions): ReminderSource => ({
  householdId: ctx.householdId,
  db: options.tx ?? ctx.db,
  actor: { kind: ctx.actor.kind, memberId: ctx.member.id },
  now: ctx.now,
});

async function toRotations(db: TenantDb, records: readonly RotationRecord[], now: Date, timeZone?: string): Promise<Rotation[]> {
  const today = todayIn(timeZone ?? (await householdTimezone(db)), now);
  const rotations: Rotation[] = [];
  for (const record of records) {
    if (record.ref === null) continue;
    const eligible = await eligibilityOf(db, record.memberIds, record.ref);
    rotations.push({
      id: record.id,
      ref: record.ref,
      mode: record.mode,
      memberIds: [...record.memberIds],
      anchorDate: record.anchorDate,
      currentMemberId: record.mode === "OCCURRENCE" ? record.currentMemberId : null,
      todayMemberId: assigneeFor(record, today, eligible),
    });
  }
  return rotations;
}

const sameRef = (a: EntityRef, b: EntityRef) => a.moduleId === b.moduleId && a.entityType === b.entityType && a.entityId === b.entityId;

/** Como `upsertRotation`, sin contexto de hogar: para trabajos y suscriptores de eventos. */
export async function upsertRotationFrom(source: ReminderSource, ref: EntityRef, input: RotationInput): Promise<Rotation> {
  assertRemindable(ref);
  return source.db.transaction(async (tx) => {
    const { now } = source;
    // El mismo orden que cerrar una ocurrencia: series, luego el turno, luego sus recordatorios.
    await lockSeries(tx);
    const fields: RotationFields = { mode: input.mode, memberIds: input.memberIds, anchorDate: input.anchorDate ?? null, currentMemberId: input.currentMemberId };
    await assertRotationFields(tx, fields);
    const [found] = await loadRotations(tx, { refs: [ref] });
    let record: RotationRecord;
    if (found) {
      const locked = (await loadRotation(tx, found.id, { forUpdate: true })) ?? found;
      record = await updateRotation(tx, locked, fields, now);
      await reassignRotationReminders(tx, record, await householdTimezone(tx));
    } else {
      record = await insertRotation(tx, fields, { ref, createdByMemberId: source.actor?.memberId ?? null }, now);
    }
    return (await toRotations(tx, [record], now))[0] as Rotation;
  });
}

/**
 * Crea o cambia el turno de una entidad (una por entidad). Cambiarlo vuelve a calcular a quién le
 * toca cada recordatorio pendiente con él. Se llama DENTRO de la transacción de la escritura del
 * módulo, con su cliente en `tx`.
 */
export async function upsertRotation(ctx: HouseholdContext, ref: EntityRef, input: RotationInput, options: RotationOptions = {}): Promise<Rotation> {
  requirePermission(ctx, "core.reminder.create");
  requireModuleAccess(ctx, ref);
  return upsertRotationFrom(sourceOf(ctx, options), ref, input);
}

/** Como `removeRotation`, sin contexto de hogar. */
export async function removeRotationFrom(source: ReminderSource, ref: EntityRef): Promise<void> {
  await source.db.transaction(async (tx) => {
    await lockSeries(tx);
    const [found] = await loadRotations(tx, { refs: [ref] });
    if (!found) return;
    await loadRotation(tx, found.id, { forUpdate: true });
    // Sus recordatorios se quedan sin turno y con el asignado que tenían.
    await deleteRotation(tx, found.id);
  });
}

/** Quita el turno de una entidad (al borrarla o al dejar de repartir la tarea). Sin él, nada. */
export async function removeRotation(ctx: HouseholdContext, ref: EntityRef, options: RotationOptions = {}): Promise<void> {
  requirePermission(ctx, "core.reminder.create");
  requireModuleAccess(ctx, ref);
  await removeRotationFrom(sourceOf(ctx, options), ref);
}

/** Como `getRotationsFor`, sin contexto de hogar. */
export async function getRotationsFrom(source: Pick<ReminderSource, "db" | "now">, refs: readonly EntityRef[]): Promise<Rotation[]> {
  const records = await loadRotations(source.db, { refs });
  return toRotations(source.db, records, source.now);
}

/** Fuera los de una entidad que este miembro no ve (`@/core/entity-visibility`). */
async function seenAmong<T extends { ref: EntityRef | null }>(ctx: HouseholdContext, records: readonly T[]): Promise<T[]> {
  const seen: T[] = [];
  for (const record of records) if (await isSeenBy(ctx.db, record.ref, ctx.member.id)) seen.push(record);
  return seen;
}

/** Los turnos de varias entidades, de una vez. Las de un módulo que el miembro no ve no salen. */
export async function getRotationsFor(ctx: HouseholdContext, refs: readonly EntityRef[]): Promise<Rotation[]> {
  requirePermission(ctx, "core.calendar.read");
  const visible = refs.filter((ref) => ref.moduleId !== "core" && ctx.canAccessModule(ref.moduleId));
  const records = await loadRotations(ctx.db, { refs: visible });
  return toRotations(ctx.db, await seenAmong(ctx, records), ctx.now, ctx.household.timezone);
}

/** El turno de una entidad, o `null`. */
export async function getRotationFor(ctx: HouseholdContext, ref: EntityRef): Promise<Rotation | null> {
  return (await getRotationsFor(ctx, [ref])).find((rotation) => sameRef(rotation.ref, ref)) ?? null;
}

/** Los turnos de un módulo en los que hoy le toca a `memberId` («a quién le toca hoy»). */
export async function listRotationsByCurrentMember(ctx: HouseholdContext, memberId: string, options: { moduleId: ModuleId }): Promise<Rotation[]> {
  requirePermission(ctx, "core.calendar.read");
  if (!ctx.canAccessModule(options.moduleId)) return [];
  const records = await loadRotations(ctx.db, { moduleId: options.moduleId });
  return (await toRotations(ctx.db, await seenAmong(ctx, records), ctx.now, ctx.household.timezone)).filter((rotation) => rotation.todayMemberId === memberId);
}
