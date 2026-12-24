import { sql } from "kysely";
import type {
  HouseholdCreateInput,
  HouseholdDetail,
  HouseholdModule,
  HouseholdSetStatusInput,
  HouseholdSummary,
  HouseholdUpdateInput,
  Page,
} from "@fogarr/core/contract";
import {
  buildPermissionIndex,
  canCreateHouseholds,
  canTransitionStatus,
  effectivePermissions,
  FeatureDisabledError,
  ForbiddenError,
  initialModules,
  isModuleAllowed,
  NotFoundError,
  PolicyError,
  ValidationError,
  type ModuleDescriptor,
  type ModuleId,
} from "@fogarr/core/kernel";
import type { Locale } from "@fogarr/core/i18n";
import { createId } from "@fogarr/core/lib/ids";
import { attachmentUsageOf } from "@/core/attachments";
import { getRootDb } from "@/core/db/root";
import { emit } from "@/core/events";
import { isActiveInstanceAdmin, readInstancePolicies } from "@/core/instance";
import type { Actor, HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { discardMissedNotices } from "@/core/reminders";
import { enabledModulesOf, permissionSubjectOf, type HouseholdContextSource } from "./context";
import { insertOwnedHousehold, type ModuleSetup } from "./create";
import { inHouseholdTransaction, isTimeZone, type HouseholdPatch } from "./household-row";

export interface ModuleListingOptions {
  descriptors: readonly ModuleDescriptor[];
  disabledModules: readonly ModuleId[];
  /** Traduce una clave i18n al idioma del destinatario (el servidor compone el texto). */
  translate: (key: string) => string;
}

/**
 * Módulos del hogar con `name` e `icon` ya resueltos: los clientes los cruzan con sus
 * descriptores y abren en la web los que no conocen. No se listan los módulos retirados
 * en toda la instancia.
 */
export function listHouseholdModules(
  ctx: HouseholdContext,
  source: HouseholdContextSource,
  options: ModuleListingOptions,
): Page<HouseholdModule> {
  const enabled = enabledModulesOf(source, options.descriptors, options.disabledModules);
  const items = options.descriptors
    .filter((descriptor) => !options.disabledModules.includes(descriptor.id))
    .map((descriptor) => ({
      id: descriptor.id,
      enabled: enabled.has(descriptor.id),
      allowed: isModuleAllowed(descriptor, ctx.household.type),
      name: options.translate(descriptor.nameKey),
      icon: descriptor.icon,
      version: descriptor.version,
    }));
  return { items, nextCursor: null };
}

/** Hogar, miembro actual, módulos y permisos efectivos (`contract.core.households.get`). */
export async function getHouseholdDetail(
  ctx: HouseholdContext,
  source: HouseholdContextSource,
  options: ModuleListingOptions,
): Promise<HouseholdDetail> {
  const subject = permissionSubjectOf(source, options.descriptors, options.disabledModules, ctx.actor);
  return {
    id: ctx.household.id,
    name: ctx.household.name,
    type: ctx.household.type,
    status: ctx.household.status,
    timezone: ctx.household.timezone,
    currency: ctx.household.currency,
    locale: ctx.household.locale,
    icon: ctx.household.icon,
    member: { id: ctx.member.id, displayName: ctx.member.displayName, role: ctx.member.role },
    modules: listHouseholdModules(ctx, source, options).items,
    permissions: effectivePermissions(buildPermissionIndex(options.descriptors), subject),
    attachmentUsage: await attachmentUsageOf(ctx.db),
  };
}

/**
 * Hogares en los que el actor es miembro ACTIVO (`contract.core.households.list`), del más
 * antiguo al más nuevo. No hay contexto de hogar: se lee con el Kysely sin acotar y el
 * filtro lleva el `userId` del actor a mano.
 */
export async function listMyHouseholds(actor: Actor): Promise<Page<HouseholdSummary>> {
  if (!actor.userId) return { items: [], nextCursor: null };
  // Una clave de API limitada a un hogar solo lista ese.
  const scope = actor.apiKey?.householdId ?? null;
  const items = await getRootDb()
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .where("m.userId", "=", actor.userId)
    .where("m.status", "=", "ACTIVE")
    .where("h.removalDueAt", "is", null)
    .$if(scope !== null, (query) => query.where("m.householdId", "=", scope as string))
    .select(["h.id", "h.name", "h.type", "h.status", "h.icon", "m.role"])
    .select((eb) =>
      eb
        .selectFrom("core_member as c")
        .whereRef("c.householdId", "=", "h.id")
        .where("c.status", "=", "ACTIVE")
        .select(sql<number>`count(*)::int`.as("count"))
        .as("memberCount"),
    )
    .orderBy("h.createdAt", "asc")
    .orderBy("h.id", "asc")
    .execute();
  return { items: items.map((item) => ({ ...item, memberCount: item.memberCount ?? 0 })), nextCursor: null };
}

export interface CreateHouseholdOptions extends ModuleSetup {
  /** Valores por defecto de la instancia para lo que la petición no traiga. */
  defaults: { timezone: string; currency: string; locale: Locale };
  now: Date;
}

/**
 * Crea un hogar `HOME` o `GROUP` (RF-NUC-21). En UNA transacción: el hogar, su creador como
 * `OWNER` activo y los módulos por defecto de su tipo (RF-NUC-60), ya preparados (RF-NUC-57). `EPHEMERAL` está
 * reservado (hogares efímeros aplazados sin fecha): 403 `FEATURE_DISABLED`, valga lo que
 * valga `FOGARR_EPHEMERAL_ENABLED`.
 *
 * Con el ajuste `householdCreation = adminOnly`, 403 a quien no administre la instancia, venga con la
 * credencial que venga (RF-NUC-22). El hogar personal no pasa por aquí.
 */
export async function createHousehold(
  actor: Actor,
  input: HouseholdCreateInput,
  options: CreateHouseholdOptions,
): Promise<HouseholdSummary> {
  const userId = actor.userId;
  if (!userId) throw new NotFoundError("Usuario no encontrado");
  const { householdCreation } = await readInstancePolicies();
  if (!canCreateHouseholds(householdCreation, await isActiveInstanceAdmin(userId))) {
    throw new ForbiddenError("En esta instancia solo crean hogares sus administradores");
  }
  if (input.type === "EPHEMERAL") throw new FeatureDisabledError("Los hogares efímeros no están disponibles");
  const timezone = input.timezone ?? options.defaults.timezone;
  if (!isTimeZone(timezone)) throw new ValidationError("Zona horaria no válida", { field: "timezone" });
  const { type, name } = input;
  const id = createId();

  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      const user = await trx.selectFrom("core_user").select("name").where("id", "=", userId).executeTakeFirst();
      if (!user) throw new NotFoundError("Usuario no encontrado");
      await insertOwnedHousehold(trx, {
        id,
        name,
        type,
        timezone,
        currency: input.currency ?? options.defaults.currency,
        locale: input.locale ?? options.defaults.locale,
        modules: initialModules(options.descriptors, type, options.disabledModules),
        owner: { userId, displayName: user.name },
        actor,
        descriptors: options.descriptors,
        disabledModules: options.disabledModules,
        lifecycle: options.lifecycle,
        now: options.now,
      });
    });
  return { id, name, type, status: "ACTIVE", icon: null, role: "OWNER", memberCount: 1 };
}

/**
 * Cambia el nombre, la zona horaria, el idioma o el icono (RF-NUC-24). En un hogar archivado
 * `requirePermission` responde 409 `HOUSEHOLD_NOT_WRITABLE`.
 *
 * TODO(core/households): cambio de moneda con `CURRENCY_LOCKED` (RF-NUC-24): depende de que
 * cada módulo diga si tiene importes (`HouseholdExporter.summary`), que aún no existe.
 */
export async function updateHousehold(ctx: HouseholdContext, input: HouseholdUpdateInput): Promise<void> {
  requirePermission(ctx, "core.household.update");
  if (input.timezone !== undefined && !isTimeZone(input.timezone)) {
    throw new ValidationError("Zona horaria no válida", { field: "timezone" });
  }
  const patch: HouseholdPatch = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.timezone !== undefined) patch.timezone = input.timezone;
  if (input.locale !== undefined) patch.locale = input.locale;
  if (input.icon !== undefined) patch.icon = input.icon;
  if (Object.keys(patch).length === 0) return;
  // Solo lo que cambia DE VERDAD respecto al hogar que cargó la petición.
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of ["name", "timezone", "locale", "icon"] as const) {
    const to = patch[field];
    if (to !== undefined && to !== ctx.household[field]) changes[field] = { from: ctx.household[field], to };
  }
  await inHouseholdTransaction(ctx, async (tx) => {
    await tx.update(patch);
    if (Object.keys(changes).length === 0) return;
    await emit(ctx, "core.household.updated", { changes }, { tx: tx.db, changes, ref: { moduleId: "core", entityType: "household", entityId: ctx.householdId } });
  });
}

/**
 * Cambia el estado del hogar (RF-NUC-25): archivar, reabrir y pasar a «saldando cuentas»
 * (`SETTLING`) o volver de él. El permiso `core.household.archive` es de los pocos que valen
 * en un hogar archivado: si no, no se podría reabrir. El hogar personal siempre está `ACTIVE`
 * (RF-NUC-20). La transición se valida con la fila bloqueada. `SETTLING` no crea liquidaciones
 * («cerrar para liquidar», RF-GAS-42, es v1): solo hace que Gastos corte sus escrituras
 * (RF-GAS-09); el núcleo y los demás módulos siguen igual.
 *
 * Emite `core.household.statusChanged` en la misma transacción.
 *
 * Archivado, sus recordatorios quedan en pausa; al reabrirlo no se avisa de lo que tocaba
 * mientras tanto (RF-NUC-86). Cuándo estuvo archivado queda en la fila del hogar, porque la
 * actividad se purga (RF-NUC-114): lo lee `reminderPauses`.
 */
export async function setHouseholdStatus(ctx: HouseholdContext, input: HouseholdSetStatusInput): Promise<void> {
  requirePermission(ctx, "core.household.archive");
  if (ctx.household.type === "PERSONAL") throw new PolicyError("POLICY_NOT_ALLOWED", "El hogar personal no cambia de estado");
  await inHouseholdTransaction(ctx, async (tx) => {
    const current = await tx.lock();
    if (!canTransitionStatus(current.status, input.status)) {
      throw new PolicyError("INVALID_TRANSITION", "Cambio de estado no válido", { from: current.status, to: input.status });
    }
    const pause =
      current.status === "ARCHIVED" && current.archivedAt !== null
        ? { lastArchivedAt: current.archivedAt, lastReopenedAt: ctx.now < current.archivedAt ? current.archivedAt : ctx.now }
        : {};
    await tx.update({ status: input.status, archivedAt: input.status === "ARCHIVED" ? ctx.now : null, ...pause });
    if (current.status === "ARCHIVED") await discardMissedNotices(tx.db, ctx.now);
    await emit(
      ctx,
      "core.household.statusChanged",
      { from: current.status, to: input.status },
      {
        tx: tx.db,
        ref: { moduleId: "core", entityType: "household", entityId: ctx.householdId },
        summaryParams: { from: { i18n: `core.activity.status.${current.status}` }, to: { i18n: `core.activity.status.${input.status}` } },
      },
    );
  });
}
