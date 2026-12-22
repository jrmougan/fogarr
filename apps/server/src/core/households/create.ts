import type { Transaction } from "kysely";
import type { HouseholdType, MemberRole, ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { tenantDb, type DB } from "@/core/db";
import { emitFrom } from "@/core/events";
import { FIRST_STEPS_OPEN } from "@/core/first-steps";
import type { Actor, ModuleLifecycle } from "@/core/kernel";
import { buildHouseholdContext } from "./context";

// ÚNICO camino por el que nace un hogar en la aplicación: el asistente (RF-NUC-02), el registro
// (RF-NUC-10), el alta por SSO (RF-NUC-16) y «crear hogar» (RF-NUC-21). El importador de killbill tiene el suyo, y a propósito
// no prepara los módulos (RF-NUC-57).

/** `lifecycle` del manifiesto de servidor de un módulo, si lo declara. */
export type ModuleLifecycleOf = (moduleId: ModuleId) => ModuleLifecycle | undefined;

/** Lo que hace falta del registro de módulos para prepararlos en un hogar. */
export interface ModuleSetup {
  descriptors: readonly ModuleDescriptor[];
  /** Módulos retirados para toda la instancia (`FOGARR_DISABLED_MODULES`). */
  disabledModules: readonly ModuleId[];
  lifecycle: ModuleLifecycleOf | undefined;
}

export interface NewOwnedHousehold extends ModuleSetup {
  id: string;
  name: string;
  type: HouseholdType;
  timezone: string;
  currency: string;
  locale: string;
  /** Módulos con los que nace activo. */
  modules: readonly ModuleId[];
  owner: { userId: string; displayName: string };
  /** Quién lo crea: su propietario, por la vía que sea (`userId` = `owner.userId`). */
  actor: Actor;
  /** Si se indica, se emite además `core.member.joined` para el propietario con esa vía. */
  via?: "setup";
  /** Su propietario empieza con la tarjeta «Primeros pasos» abierta (RF-NUC-04). Solo el asistente. */
  firstSteps?: boolean;
  now: Date;
}

/**
 * Inserta un hogar con su creador como `OWNER` activo y sus módulos iniciales, emite
 * `core.household.created` (y, con `via`, `core.member.joined`) y ejecuta `lifecycle.onEnable` de
 * cada módulo, TODO en la transacción de quien llama (RF-NUC-21, RF-NUC-57): si un módulo no se
 * puede preparar, no hay hogar. Devuelve el `id` del miembro.
 */
export async function insertOwnedHousehold(trx: Transaction<DB>, household: NewOwnedHousehold): Promise<string> {
  const { id, name, type, timezone, currency, locale, now, owner, actor } = household;
  const memberId = createId();
  await trx
    .insertInto("core_household")
    .values({ id, name, type, timezone, currency, locale, createdByUserId: owner.userId, createdAt: now, updatedAt: now })
    .execute();
  await trx
    .insertInto("core_member")
    .values({
      id: memberId,
      householdId: id,
      userId: owner.userId,
      displayName: owner.displayName,
      role: "OWNER",
      ...(household.firstSteps ? { preferences: FIRST_STEPS_OPEN } : {}),
      joinedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .execute();
  if (household.modules.length > 0) {
    await trx
      .insertInto("core_household_module")
      .values(household.modules.map((moduleId) => ({ householdId: id, moduleId, enabled: true, enabledAt: now })))
      .execute();
  }
  const db = tenantDb(trx, id);
  const source = { householdId: id, db, actor: { kind: actor.kind, memberId }, now };
  await emitFrom(source, "core.household.created", { householdId: id, type }, { ref: { moduleId: "core", entityType: "household", entityId: id } });
  if (household.via) {
    await emitFrom(
      source,
      "core.member.joined",
      { memberId, role: "OWNER", via: household.via },
      { ref: { moduleId: "core", entityType: "member", entityId: memberId }, summaryParams: { name: { member: memberId } } },
    );
  }

  const role: MemberRole = "OWNER";
  const ctx = buildHouseholdContext(
    {
      household: { id, name, type, status: "ACTIVE", timezone, currency, locale, icon: null },
      member: { id: memberId, displayName: owner.displayName, role, userId: owner.userId },
      modules: household.modules.map((moduleId) => ({ moduleId, enabled: true })),
      moduleAccess: [],
    },
    { actor, db, now, descriptors: household.descriptors, disabledModules: household.disabledModules },
  );
  for (const moduleId of household.modules) {
    const onEnable = await household.lifecycle?.(moduleId)?.onEnable?.();
    await onEnable?.(ctx);
  }
  return memberId;
}
