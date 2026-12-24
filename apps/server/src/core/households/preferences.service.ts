import { sql } from "kysely";
import type { MemberPreferences, MemberPreferencesInput } from "@fogarr/core/contract";
import { ForbiddenError, NotFoundError } from "@fogarr/core/kernel";
import { jsonb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission, requireWritingActor } from "@/core/permissions";

// Panel y barra inferior de cada miembro (docs/spec/01-nucleo.md, RF-NUC-65), en
// `core_member.preferences`: claves `dashboard` y `bar`. La columna guarda más cosas (`firstSteps`):
// se escribe fusionando. Es una preferencia personal: no emite eventos ni deja actividad.

const textList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
const asRecord = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

function toPreferences(stored: unknown): MemberPreferences {
  const { dashboard, bar } = asRecord(stored);
  return {
    dashboard: dashboard ? { order: textList(asRecord(dashboard)["order"]), hidden: textList(asRecord(dashboard)["hidden"]) } : null,
    bar: bar ? textList(bar) : null,
  };
}

/** MIS preferencias en este hogar. */
export async function getMemberPreferences(ctx: HouseholdContext): Promise<MemberPreferences> {
  const row = await ctx.db.selectFrom("core_member").select("preferences").where("id", "=", ctx.member.id).executeTakeFirst();
  return toPreferences(row?.preferences);
}

/**
 * Guarda MIS preferencias (`contract.core.members.setPreferences`). Solo exige ser miembro: vale con el
 * hogar archivado. Las de otro miembro no las cambia nadie, tampoco un `OWNER`.
 */
export async function setMemberPreferences(ctx: HouseholdContext, input: MemberPreferencesInput & { memberId: string }): Promise<MemberPreferences> {
  requireWritingActor(ctx.actor);
  requirePermission(ctx, "core.household.read");
  if (input.memberId !== ctx.member.id) {
    const other = await ctx.db.selectFrom("core_member").select("id").where("id", "=", input.memberId).executeTakeFirst();
    if (!other) throw new NotFoundError("Miembro no encontrado");
    throw new ForbiddenError("Las preferencias de otro miembro no se cambian");
  }
  const unique = (ids: readonly string[]) => [...new Set(ids)];
  const values = {
    ...(input.dashboard ? { dashboard: { order: unique(input.dashboard.order), hidden: unique(input.dashboard.hidden) } } : {}),
    ...(input.bar ? { bar: unique(input.bar) } : {}),
  };
  const cleared = [...(input.dashboard === null ? ["dashboard"] : []), ...(input.bar === null ? ["bar"] : [])];
  const row = await ctx.db
    .updateTable("core_member")
    .set((eb) => ({ preferences: sql<string>`(coalesce(${eb.ref("preferences")}, '{}'::jsonb) || ${jsonb(values)}::jsonb) - ${cleared}::text[]`, updatedAt: ctx.now }))
    .where("id", "=", ctx.member.id)
    .returning("preferences")
    .executeTakeFirst();
  return toPreferences(row?.preferences);
}
