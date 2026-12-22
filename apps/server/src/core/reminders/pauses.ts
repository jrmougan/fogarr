import type { TenantDb } from "@/core/db";

/** Rato en que un módulo no avisaba en un hogar (RF-NUC-86), ya terminado. */
export interface ReminderPause {
  from: Date;
  to: Date;
}

/** ¿Es esa clave de la actividad la del estado `ARCHIVED`? */
const isArchived = (params: unknown, side: "from" | "to"): boolean => {
  const value = (params as Record<string, { i18n?: unknown } | undefined> | null)?.[side];
  return value?.i18n === "core.activity.status.ARCHIVED";
};

/**
 * Las últimas pausas de los recordatorios de un módulo: desactivado, o con el hogar archivado. Para el
 * módulo que crea él mismo la ocurrencia siguiente (una toma sin repetición): lo que tocaba en una pausa
 * se salta, como hace `discardMissedNotices` con las series, y lo de una parada del servidor no
 * (RF-NUC-169 m). La fecha en que se archivó el hogar solo queda en la actividad: reabrirlo borra
 * `archivedAt`.
 */
export async function reminderPauses(db: TenantDb, moduleId: string): Promise<ReminderPause[]> {
  const pauses: ReminderPause[] = [];
  const state = await db.selectFrom("core_household_module").select(["enabledAt", "disabledAt"]).where("moduleId", "=", moduleId).executeTakeFirst();
  if (state?.enabledAt && state.disabledAt && state.disabledAt < state.enabledAt) pauses.push({ from: state.disabledAt, to: state.enabledAt });
  const changes = await db.selectFrom("core_activity").select(["summaryParams", "createdAt"]).where("event", "=", "core.household.statusChanged").orderBy("createdAt", "desc").orderBy("id", "desc").limit(20).execute();
  const reopened = changes.findIndex((change) => isArchived(change.summaryParams, "from"));
  const archived = reopened < 0 ? undefined : changes.slice(reopened + 1).find((change) => isArchived(change.summaryParams, "to"));
  if (archived) pauses.push({ from: archived.createdAt, to: (changes[reopened] as (typeof changes)[number]).createdAt });
  return pauses;
}
