import { isModuleId, ValidationError, type EntityRef, type ModuleId } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { assigneeFor, nextAssignee, type RotationEligibility, type RotationMode, type RotationState } from "@fogarr/core/lib/rotation";
import type { TenantDb } from "@/core/db";
import { membersWhoSee } from "@/core/entity-visibility";

// Filas de `core_rotation` y `core_rotation_member` (RF-NUC-168). ÚNICO sitio que las escribe:
// el servicio `@/core/rotations`, el de recordatorios (`store.ts`, al crear y cerrar) y la baja
// de un miembro pasan por aquí. Todo va por el cliente acotado al hogar.
//
// Concurrencia: quien escribe aquí tiene ya el turno del hogar de los recordatorios
// (`lockSeries`): cerrar una ocurrencia, mover el turno y crear la siguiente van en fila.

/** Una rotación con sus miembros en orden. */
export interface RotationRecord extends RotationState {
  id: string;
  ref: EntityRef | null;
  mode: RotationMode;
  memberIds: string[];
  anchorDate: PlainDate | null;
  currentMemberId: string | null;
  createdByMemberId: string | null;
}

const ROTATION_COLUMNS = ["id", "refModule", "refType", "refId", "mode", "anchorDate", "currentMemberId", "createdByMemberId"] as const;

type RotationRow = { id: string; refModule: string | null; refType: string | null; refId: string | null; mode: RotationMode; anchorDate: string | null; currentMemberId: string | null; createdByMemberId: string | null };

async function withMembers(db: TenantDb, rows: readonly RotationRow[]): Promise<RotationRecord[]> {
  if (rows.length === 0) return [];
  const members = await db
    .selectFrom("core_rotation_member")
    .select(["rotationId", "memberId"])
    .where("rotationId", "in", rows.map((row) => row.id))
    .orderBy("rotationId")
    .orderBy("position")
    .execute();
  const byRotation = new Map<string, string[]>();
  for (const { rotationId, memberId } of members) byRotation.set(rotationId, [...(byRotation.get(rotationId) ?? []), memberId]);
  return rows.map(({ refModule, refType, refId, ...row }) => ({
    ...row,
    ref: refModule && refType && refId && (refModule === "core" || isModuleId(refModule)) ? { moduleId: refModule, entityType: refType, entityId: refId } : null,
    memberIds: byRotation.get(row.id) ?? [],
  }));
}

/** Lee una rotación del hogar; con `forUpdate`, la bloquea hasta el final de la transacción. */
export async function loadRotation(db: TenantDb, rotationId: string, options: { forUpdate?: boolean } = {}): Promise<RotationRecord | null> {
  let query = db.selectFrom("core_rotation").select(ROTATION_COLUMNS).where("id", "=", rotationId);
  if (options.forUpdate) query = query.forUpdate();
  const row = await query.executeTakeFirst();
  return row ? ((await withMembers(db, [row]))[0] ?? null) : null;
}

export async function loadRotations(db: TenantDb, where: { ids?: readonly string[]; refs?: readonly EntityRef[]; currentMemberId?: string; moduleId?: string }): Promise<RotationRecord[]> {
  let query = db.selectFrom("core_rotation").select(ROTATION_COLUMNS);
  if (where.ids) {
    if (where.ids.length === 0) return [];
    query = query.where("id", "in", [...where.ids]);
  }
  if (where.refs) {
    if (where.refs.length === 0) return [];
    const refs = where.refs;
    query = query.where((eb) => eb.or(refs.map((ref) => eb.and([eb("refModule", "=", ref.moduleId), eb("refType", "=", ref.entityType), eb("refId", "=", ref.entityId)]))));
  }
  if (where.currentMemberId !== undefined) query = query.where("currentMemberId", "=", where.currentMemberId);
  if (where.moduleId !== undefined) query = query.where("refModule", "=", where.moduleId);
  return withMembers(db, await query.orderBy("id").execute());
}

/**
 * Quién puede tener turno ahora: miembros ACTIVOS cuyo acceso al módulo de la entidad no es
 * `NONE` y que ven esa entidad, si no la ve todo el hogar (decisión por confirmar: quien no ve el módulo no puede hacerlo, así que se salta, pero
 * sigue en la lista). Un miembro sin cuenta sí puede tener turno (RF-NUC-168 f).
 */
export async function eligibilityOf(db: TenantDb, memberIds: readonly string[], of: EntityRef | ModuleId | null): Promise<RotationEligibility> {
  if (memberIds.length === 0) return () => false;
  const active = await db.selectFrom("core_member").select("id").where("id", "in", [...memberIds]).where("status", "=", "ACTIVE").execute();
  const allowed = new Set(active.map((row) => row.id));
  const ref = typeof of === "string" ? null : of;
  const moduleId = typeof of === "string" ? of : (ref?.moduleId ?? null);
  if (moduleId !== null && moduleId !== "core") {
    const hidden = await db
      .selectFrom("core_member_module_access")
      .select("memberId")
      .where("moduleId", "=", moduleId)
      .where("access", "=", "NONE")
      .where("memberId", "in", [...memberIds])
      .execute();
    for (const row of hidden) allowed.delete(row.memberId);
  }
  const seen = new Set(await membersWhoSee(db, ref, [...allowed]));
  return (memberId) => seen.has(memberId);
}

/** A quién le toca la ocurrencia del día `dueOn` de un recordatorio con esta rotación, o nadie. */
export async function rotationAssignee(db: TenantDb, rotation: RotationRecord, dueOn: PlainDate, ref: EntityRef | null): Promise<string | null> {
  return assigneeFor(rotation, dueOn, await eligibilityOf(db, rotation.memberIds, ref));
}

/**
 * `OCCURRENCE`: el turno pasa al siguiente de la lista (RF-NUC-168 c). Lo llama SOLO el cierre
 * de una ocurrencia pendiente (hecha, omitida o sin confirmar), con la rotación ya bloqueada:
 * como la ocurrencia ya no está pendiente, repetir el cierre no vuelve a llegar aquí.
 */
export async function advanceRotation(tx: TenantDb, rotation: RotationRecord, ref: EntityRef | null, now: Date): Promise<RotationRecord> {
  if (rotation.mode !== "OCCURRENCE") return rotation;
  const eligible = await eligibilityOf(tx, rotation.memberIds, ref);
  // Desde quien la tenía DE VERDAD: si al guardado se le saltó (sin acceso), el turno no se repite.
  const holder = assigneeFor(rotation, "1970-01-01", eligible) ?? rotation.currentMemberId;
  const next = nextAssignee(rotation.memberIds, holder, eligible);
  if (next === rotation.currentMemberId) return rotation;
  await tx.updateTable("core_rotation").set({ currentMemberId: next, updatedAt: now }).where("id", "=", rotation.id).execute();
  return { ...rotation, currentMemberId: next };
}

export interface RotationFields {
  mode: RotationMode;
  memberIds: readonly string[];
  anchorDate: PlainDate | null;
  /** `OCCURRENCE`: a quién le toca; por defecto, el que ya tenía turno si sigue en la lista, o el primero. */
  currentMemberId?: string | null | undefined;
}

/** Reglas que el esquema no expresa: miembros activos de ESTE hogar, sin repetir, al menos uno (422). */
export async function assertRotationFields(db: TenantDb, fields: RotationFields): Promise<void> {
  const { memberIds } = fields;
  if (memberIds.length === 0) throw new ValidationError("El turno necesita al menos un miembro", { field: "rotation.memberIds" });
  if (new Set(memberIds).size !== memberIds.length) throw new ValidationError("Un miembro aparece dos veces en el turno", { field: "rotation.memberIds" });
  const found = await db.selectFrom("core_member").select("id").where("id", "in", [...memberIds]).where("status", "=", "ACTIVE").execute();
  if (found.length !== memberIds.length) throw new ValidationError("Solo pueden tener turno miembros activos del hogar", { field: "rotation.memberIds" });
  if (fields.mode !== "OCCURRENCE" && fields.anchorDate === null) throw new ValidationError("Indica la fecha de partida del turno", { field: "rotation.anchorDate" });
  if (fields.currentMemberId != null && !memberIds.includes(fields.currentMemberId)) throw new ValidationError("Quien tiene el turno debe estar en la lista", { field: "rotation.currentMemberId" });
}

async function writeMembers(tx: TenantDb, rotationId: string, memberIds: readonly string[]): Promise<void> {
  await tx.deleteFrom("core_rotation_member").where("rotationId", "=", rotationId).execute();
  if (memberIds.length > 0) await tx.insertInto("core_rotation_member").values(memberIds.map((memberId, position) => ({ rotationId, memberId, position }))).execute();
  // Como en los asignados: una baja simultánea bloquea el hogar; al seguir, quien acaba de salir
  // no puede quedarse en la lista.
  await tx
    .deleteFrom("core_rotation_member")
    .where("rotationId", "=", rotationId)
    .where("memberId", "in", (eb) => eb.selectFrom("core_member").select("id").where("status", "<>", "ACTIVE"))
    .execute();
}

const currentFor = (fields: RotationFields, previous: string | null): string | null => {
  if (fields.mode !== "OCCURRENCE") return null;
  if (fields.currentMemberId != null) return fields.currentMemberId;
  return previous !== null && fields.memberIds.includes(previous) ? previous : (fields.memberIds[0] ?? null);
};

/** Crea una rotación (ya validada). `ref` nulo: la de un recordatorio manual. */
export async function insertRotation(tx: TenantDb, fields: RotationFields, origin: { ref: EntityRef | null; createdByMemberId: string | null }, now: Date): Promise<RotationRecord> {
  const id = createId();
  await tx
    .insertInto("core_rotation")
    .values({
      id,
      refModule: origin.ref?.moduleId ?? null,
      refType: origin.ref?.entityType ?? null,
      refId: origin.ref?.entityId ?? null,
      mode: fields.mode,
      anchorDate: fields.mode === "OCCURRENCE" ? null : fields.anchorDate,
      currentMemberId: currentFor(fields, null),
      createdByMemberId: origin.createdByMemberId,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  await writeMembers(tx, id, fields.memberIds);
  return (await loadRotation(tx, id)) as RotationRecord;
}

/** Cambia una rotación (bloqueada). Quien tenía el turno lo conserva si sigue en la lista. */
export async function updateRotation(tx: TenantDb, current: RotationRecord, fields: RotationFields, now: Date): Promise<RotationRecord> {
  await tx
    .updateTable("core_rotation")
    .set({ mode: fields.mode, anchorDate: fields.mode === "OCCURRENCE" ? null : fields.anchorDate, currentMemberId: currentFor(fields, current.currentMemberId), updatedAt: now })
    .where("id", "=", current.id)
    .execute();
  await writeMembers(tx, current.id, fields.memberIds);
  return (await loadRotation(tx, current.id)) as RotationRecord;
}

/** Borra una rotación; sus recordatorios se quedan sin ella (`SET NULL`) y con el asignado que tenían. */
export async function deleteRotation(tx: TenantDb, rotationId: string): Promise<void> {
  await tx.deleteFrom("core_rotation").where("id", "=", rotationId).execute();
}
