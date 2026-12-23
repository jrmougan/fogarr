import { NotFoundError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import {
  EXPENSE_SETTLEMENT_METHODS,
  EXPENSES_DEFAULT_SETTINGS,
  expensesSettingsSchema,
  type ExpensesSettings,
  type ExpensesSettingsSetInput,
  type MemberProfile,
  type MemberProfileSetInput,
} from "@fogarr/module-expenses/domain/types";
import type { Page } from "@fogarr/core/contract";
import type { TenantDb } from "@/core/db";
import { getModuleSettings, setModuleSettings } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { requireActiveHousehold } from "./errors";
import { loadGuardians, loadMembers, loadProfiles } from "./members";

/**
 * Ajustes de Gastos en el hogar (apartado 4.3), completados con los valores por defecto.
 * Lo guardado que no cumpla el esquema (de una versión futura, o tocado a mano) se ignora
 * campo a campo: nunca rompe el alta de un gasto.
 */
export async function readSettings(ctx: Pick<HouseholdContext, "db">, db: TenantDb = ctx.db): Promise<ExpensesSettings> {
  const stored = await getModuleSettings(ctx, "expenses", db);
  const settings = { ...EXPENSES_DEFAULT_SETTINGS };
  for (const key of Object.keys(expensesSettingsSchema.shape) as Array<keyof ExpensesSettings>) {
    const parsed = expensesSettingsSchema.shape[key].safeParse(stored[key]);
    if (parsed.success) Object.assign(settings, { [key]: parsed.data });
  }
  return settings;
}

export function getSettings(ctx: HouseholdContext): Promise<ExpensesSettings> {
  return readSettings(ctx);
}

/**
 * Cambia el reparto predeterminado del hogar (RF-GAS-20; solo afecta a los gastos nuevos) y
 * los métodos de pago que ofrece al saldar (RF-GAS-37; los pagos ya registrados no cambian).
 */
export async function setSettings(ctx: HouseholdContext, input: ExpensesSettingsSetInput): Promise<ExpensesSettings> {
  requirePermission(ctx, "expenses.settings.manage");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    const current = await readSettings(ctx, tx);
    const next: ExpensesSettings = {
      ...current,
      ...(input.defaultSplitStrategy ? { defaultSplitStrategy: input.defaultSplitStrategy } : {}),
      // Sin repetidos y en el orden del enumerado.
      ...(input.settlementMethods ? { settlementMethods: EXPENSE_SETTLEMENT_METHODS.filter((method) => input.settlementMethods?.includes(method)) } : {}),
    };
    await setModuleSettings(ctx, "expenses", next, tx);
    return next;
  });
}

/** Perfiles de los miembros activos, con sus tutores de hoy. Con `db`, dentro de una escritura. */
export async function loadMemberProfiles(db: TenantDb): Promise<MemberProfile[]> {
  const members = await loadMembers(db);
  const guardians = await loadGuardians(db, members);
  return (await loadProfiles(db, members)).map((profile) => ({ ...profile, guardianMemberIds: guardians.get(profile.memberId) ?? [] }));
}

/** Perfil de reparto de cada miembro activo, en orden canónico (RF-GAS-18), con sus tutores (RF-GAS-19). */
export async function listMemberProfiles(ctx: HouseholdContext): Promise<Page<MemberProfile>> {
  return { items: await loadMemberProfiles(ctx.db), nextCursor: null };
}

export async function getMemberProfile(ctx: HouseholdContext, input: { memberId: string }): Promise<MemberProfile> {
  const profile = (await listMemberProfiles(ctx)).items.find((item) => item.memberId === input.memberId);
  if (!profile) throw new NotFoundError("Miembro no encontrado");
  return profile;
}

/** Cambia «incluir en el reparto por defecto» o el peso por defecto de un miembro activo (RF-GAS-18). */
export async function setMemberProfile(ctx: HouseholdContext, input: MemberProfileSetInput & { memberId: string }): Promise<MemberProfile> {
  requirePermission(ctx, "expenses.settings.manage");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    const current = (await loadMemberProfiles(tx)).find((item) => item.memberId === input.memberId);
    // Un miembro de otro hogar, uno que no existe y uno que ya salió dan la misma respuesta.
    if (!current) throw new NotFoundError("Miembro no encontrado");
    const next: MemberProfile = {
      ...current,
      includeInDefaultSplit: input.includeInDefaultSplit ?? current.includeInDefaultSplit,
      defaultShares: input.defaultShares ?? current.defaultShares,
    };
    const values = { includeInDefaultSplit: next.includeInDefaultSplit, defaultShares: next.defaultShares, updatedAt: ctx.now };
    await tx
      .insertInto("expenses_member_profile")
      .values({ id: createId(), memberId: next.memberId, createdAt: ctx.now, ...values })
      .onConflict((conflict) => conflict.columns(["householdId", "memberId"]).doUpdateSet(values))
      .execute();
    return next;
  });
}
