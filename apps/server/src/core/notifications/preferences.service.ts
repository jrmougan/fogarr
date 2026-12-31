import type { Kysely } from "kysely";
import { OWN_ROW_NOTICES, REMINDERS_SCOPE, type HouseholdNotificationPreferences, type NotificationPreferences, type NotificationPreferencesSetInput } from "@fogarr/core/contract";
import { ForbiddenError, NotFoundError, ValidationError, type HouseholdType } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import type { Translate } from "@/core/i18n";
import type { Actor, HouseholdContext } from "@/core/kernel";
import { isMailActive } from "@/core/mail";
import { isChatActive } from "./chat/state";
import { notificationsConfig } from "./notifications.service";
import { loadPreferences } from "./preference-store";
import { isPushActive } from "./push/state";
import { chosenFor, isMuted, moduleOfScope, MUTE_SCOPE, type OptionalChannel, type PreferenceRow } from "./scope";

// Mis preferencias de avisos (docs/spec/01-nucleo.md, RF-NUC-94). Son de la PERSONA, no del hogar:
// nadie cambia las de otro y valen también en un hogar archivado. Qué significan lo dice `./scope`.

interface Options {
  translate: Translate;
}

interface Membership {
  householdId: string;
  memberId: string;
  name: string;
  type: HouseholdType;
  icon: string | null;
}

const CHANNELS: readonly OptionalChannel[] = ["PUSH", "EMAIL", "CHAT"];

function present(household: Membership, moduleIds: ReadonlySet<string>, preferences: readonly PreferenceRow[], { translate }: Options): HouseholdNotificationPreferences {
  const row = (scope: string, name: string, icon: string) => ({ scope, name, icon, push: chosenFor(preferences, scope, "PUSH"), email: chosenFor(preferences, scope, "EMAIL"), chat: chosenFor(preferences, scope, "CHAT") });
  return {
    householdId: household.householdId,
    name: household.name,
    type: household.type,
    icon: household.icon,
    muted: isMuted(preferences),
    rows: [
      row(REMINDERS_SCOPE, translate("core.reminders.title"), "Bell"),
      ...notificationsConfig()
        .descriptors.filter((descriptor) => moduleIds.has(descriptor.id))
        .flatMap((descriptor) => [
          row(descriptor.id, translate(descriptor.nameKey), descriptor.icon),
          ...OWN_ROW_NOTICES.filter((type) => moduleOfScope(type) === descriptor.id).map((type) => row(type, translate(`core.notificationPreferences.ownRows.${type}`), descriptor.icon)),
        ]),
    ],
  };
}

/** Módulos de los que cada miembro puede recibir avisos: activos, no retirados y sin acceso `NONE`, como en `notify`. */
async function modulesFor(root: Kysely<DB>, households: readonly Membership[]): Promise<Map<string, Set<string>>> {
  if (households.length === 0) return new Map();
  const householdIds = households.map((household) => household.householdId);
  const [enabled, denied] = await Promise.all([
    root.selectFrom("core_household_module").select(["householdId", "moduleId"]).where("householdId", "in", householdIds).where("enabled", "=", true).execute(),
    root
      .selectFrom("core_member_module_access")
      .select(["householdId", "moduleId"])
      .where("householdId", "in", householdIds)
      .where("memberId", "in", households.map((household) => household.memberId))
      .where("access", "=", "NONE")
      .execute(),
  ]);
  const retired = notificationsConfig().disabledModules as readonly string[];
  const hidden = new Set(denied.map((row) => `${row.householdId}:${row.moduleId}`));
  return new Map(
    householdIds.map((householdId) => [
      householdId,
      new Set(enabled.filter((row) => row.householdId === householdId && !retired.includes(row.moduleId) && !hidden.has(`${householdId}:${row.moduleId}`)).map((row) => row.moduleId)),
    ]),
  );
}

export async function getNotificationPreferences(actor: Actor, options: Options): Promise<NotificationPreferences> {
  const channels = { push: isPushActive(), email: isMailActive() };
  const { userId } = actor;
  if (!userId) return { channels: { ...channels, chat: false }, pushDeviceCount: 0, households: [] };
  const root = getRootDb();
  // Una clave de API limitada a un hogar solo ve ese.
  const only = actor.apiKey?.householdId ?? null;
  const households: Membership[] = await root
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .select(["h.id as householdId", "m.id as memberId", "h.name", "h.type", "h.icon"])
    .where("m.userId", "=", userId)
    .where("m.status", "=", "ACTIVE")
    .where("h.removalDueAt", "is", null)
    .$if(only !== null, (query) => query.where("m.householdId", "=", only as string))
    .orderBy("h.createdAt")
    .orderBy("h.id")
    .execute();
  const [modules, preferencesOf, devices, chatUser] = await Promise.all([
    modulesFor(root, households),
    loadPreferences(root, households.map(({ householdId }) => ({ householdId, userId }))),
    root.selectFrom("core_device").select("id").where("userId", "=", userId).where("revokedAt", "is", null).where("pushToken", "is not", null).execute(),
    root.selectFrom("core_user").select("chatProfile").where("id", "=", userId).executeTakeFirst(),
  ]);
  return {
    // Quien no tiene un perfil de Hermes asignado no recibe nada por ahí: no se le enseña la columna.
    channels: { ...channels, chat: isChatActive() && Boolean(chatUser?.chatProfile) },
    pushDeviceCount: devices.length,
    households: households.map((household) => present(household, modules.get(household.householdId) ?? new Set(), preferencesOf({ householdId: household.householdId, userId }), options)),
  };
}

/** Cambia solo lo que se indica, en el hogar de `ctx`. */
export async function setNotificationPreferences(actor: Actor, ctx: HouseholdContext, input: NotificationPreferencesSetInput, options: Options): Promise<HouseholdNotificationPreferences> {
  const { userId } = actor;
  if (actor.kind !== "user" || !userId) throw new ForbiddenError("Las preferencias de avisos solo las cambia una persona");
  const { householdId, household, member } = ctx;
  const moduleIds = new Set<string>(notificationsConfig().descriptors.map((descriptor) => descriptor.id).filter((id) => ctx.canAccessModule(id)));
  const unknown = (input.rows ?? []).find((row) => row.scope !== REMINDERS_SCOPE && !moduleIds.has(moduleOfScope(row.scope)));
  if (unknown) throw new ValidationError("Ese módulo no está activo en el hogar", { scope: unknown.scope });

  const chosen = (input.rows ?? []).flatMap((row) => [
    ...(row.push === undefined ? [] : [{ scope: row.scope as string, channel: "PUSH" as const, enabled: row.push }]),
    ...(row.email === undefined ? [] : [{ scope: row.scope as string, channel: "EMAIL" as const, enabled: row.email }]),
    ...(row.chat === undefined ? [] : [{ scope: row.scope as string, channel: "CHAT" as const, enabled: row.chat }]),
  ]);
  if (input.muted) chosen.push(...CHANNELS.map((channel) => ({ scope: MUTE_SCOPE, channel, enabled: false })));

  const preferences = await ctx.db.transaction(async (tx) => {
    // Con el miembro retenido: una baja a la vez, que borra sus preferencias, no deja ninguna suelta.
    // Hogar antes que miembro, como en la baja.
    await tx.selectFrom("core_household").select("id").forKeyShare().execute();
    const active = await tx.selectFrom("core_member").select("id").where("id", "=", member.id).where("status", "=", "ACTIVE").forNoKeyUpdate().executeTakeFirst();
    if (!active) throw new NotFoundError("Hogar no encontrado");
    if (input.muted === false) await tx.deleteFrom("core_notification_preference").where("userId", "=", userId).where("scope", "=", MUTE_SCOPE).execute();
    for (const { scope, channel, enabled } of chosen) {
      await tx
        .insertInto("core_notification_preference")
        .values({ id: createId(), userId, scope, channel, enabled })
        .onConflict((conflict) => conflict.columns(["userId", "householdId", "scope", "channel"]).doUpdateSet({ enabled }))
        .execute();
    }
    return tx.selectFrom("core_notification_preference").select(["scope", "channel", "enabled"]).where("userId", "=", userId).execute();
  });
  return present({ householdId, memberId: member.id, name: household.name, type: household.type, icon: household.icon }, moduleIds, preferences, options);
}
