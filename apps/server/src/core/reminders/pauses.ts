import type { TenantDb } from "@/core/db";

/** Rato en que un módulo no avisaba en un hogar (RF-NUC-86), ya terminado. */
export interface ReminderPause {
  from: Date;
  to: Date;
}

/**
 * Las últimas pausas de los recordatorios de un módulo: desactivado, o con el hogar archivado. Para el
 * módulo que crea él mismo la ocurrencia siguiente (una toma sin repetición): lo que tocaba en una pausa
 * se salta, como hace `discardMissedNotices` con las series, y lo de una parada del servidor no
 * (RF-NUC-169 m). Reabrir un hogar borra `archivedAt` y guarda cuándo estuvo archivado en
 * `lastArchivedAt` y `lastReopenedAt`: la actividad no sirve, porque se purga (RF-NUC-114).
 */
export async function reminderPauses(db: TenantDb, moduleId: string): Promise<ReminderPause[]> {
  const pauses: ReminderPause[] = [];
  const state = await db.selectFrom("core_household_module").select(["enabledAt", "disabledAt"]).where("moduleId", "=", moduleId).executeTakeFirst();
  if (state?.enabledAt && state.disabledAt && state.disabledAt < state.enabledAt) pauses.push({ from: state.disabledAt, to: state.enabledAt });
  const household = await db.selectFrom("core_household").select(["lastArchivedAt", "lastReopenedAt"]).executeTakeFirst();
  if (household?.lastArchivedAt && household.lastReopenedAt) pauses.push({ from: household.lastArchivedAt, to: household.lastReopenedAt });
  return pauses;
}
