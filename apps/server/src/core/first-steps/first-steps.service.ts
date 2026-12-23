import { sql } from "kysely";
import type { FirstSteps } from "@fogarr/core/contract";
import { householdPolicy } from "@fogarr/core/kernel";
import { hasDevices } from "@/core/devices";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission, requireWritingActor } from "@/core/permissions";
import { closed } from "./state";

// Tarjeta «Primeros pasos» del miembro actual (docs/spec/01-nucleo.md, RF-NUC-04). Es una
// preferencia personal: no emite eventos ni deja actividad.

export interface FirstStepsOptions {
  /** `FOGARR_DEVICE_PAIRING`: con `off` no hay paso de la aplicación. */
  pairingEnabled: boolean;
}

/** ¿Tengo la tarjeta abierta en este hogar? */
export async function isFirstStepsOpen(ctx: HouseholdContext): Promise<boolean> {
  const row = await ctx.db
    .selectFrom("core_member")
    .select((eb) => sql<string | null>`${eb.ref("preferences")}->>'firstSteps'`.as("state"))
    .where("id", "=", ctx.member.id)
    .executeTakeFirst();
  return row?.state === "open";
}

/** «Invitar» está hecho con un enlace sin revocar (aunque haya caducado o se haya usado) o con otra persona con cuenta. */
async function hasInvited(ctx: HouseholdContext): Promise<boolean> {
  const invite = await ctx.db.selectFrom("core_household_invite").select("id").where("revokedAt", "is", null).limit(1).executeTakeFirst();
  if (invite) return true;
  const other = await ctx.db
    .selectFrom("core_member")
    .select("id")
    .where("id", "!=", ctx.member.id)
    .where("status", "=", "ACTIVE")
    .where("userId", "is not", null)
    .limit(1)
    .executeTakeFirst();
  return other !== undefined;
}

/** Los pasos que me tocan a mí en este hogar, en orden, y cuáles están hechos (`contract.core.firstSteps.get`). */
export async function getFirstSteps(ctx: HouseholdContext, options: FirstStepsOptions): Promise<FirstSteps> {
  const steps: FirstSteps["steps"] = [];
  if (ctx.can("core.member.invite") && householdPolicy(ctx.household.type).allowsInvites) {
    steps.push({ id: "invite", done: await hasInvited(ctx) });
  }
  if (options.pairingEnabled && ctx.member.userId) {
    steps.push({ id: "pairDevice", done: await hasDevices(ctx.member.userId) });
  }
  return { open: await isFirstStepsOpen(ctx), steps };
}

/**
 * Cierra para siempre MI tarjeta en este hogar (`contract.core.firstSteps.close`). Solo exige ser
 * miembro: vale con el hogar archivado, y repetirlo no cambia nada.
 */
export async function closeFirstSteps(ctx: HouseholdContext, options: FirstStepsOptions): Promise<FirstSteps> {
  requireWritingActor(ctx.actor);
  requirePermission(ctx, "core.household.read");
  await ctx.db
    .updateTable("core_member")
    .set((eb) => ({ preferences: closed(sql`${eb.ref("preferences")}`), updatedAt: ctx.now }))
    .where("id", "=", ctx.member.id)
    .where((eb) => sql<boolean>`${eb.ref("preferences")}->>'firstSteps' is distinct from 'closed'`)
    .execute();
  return getFirstSteps(ctx, options);
}
