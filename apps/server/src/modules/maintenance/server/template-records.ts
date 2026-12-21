import type { Selectable } from "kysely";
import type { ChecklistStep } from "@fogarr/module-maintenance/domain/types";
import type { DB, TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";

// Plantillas (RF-MAN-23 y RF-MAN-25): el cliente acotado devuelve las de sistema y las del hogar.

export type TemplateRow = Omit<Selectable<DB["maintenance_task_template"]>, "householdId" | "createdByMemberId" | "createdAt" | "updatedAt">;

export const TEMPLATE_COLUMNS = [
  "id",
  "isSystem",
  "key",
  "title",
  "description",
  "checklist",
  "assetCategoryKeys",
  "supplies",
  "recurrenceUnit",
  "recurrenceEvery",
  "recurrenceAnchor",
  "suggestedMonth",
  "estimatedMinutes",
  "requiresProfessional",
  "icon",
  "sortOrder",
] as const;

export const templateQuery = (db: TenantDb) => db.selectFrom("maintenance_task_template").select(TEMPLATE_COLUMNS);

export async function templatesByKey(db: TenantDb, keys: readonly string[]): Promise<Map<string, TemplateRow>> {
  if (keys.length === 0) return new Map();
  // Las del hogar llevan una clave propia (`own_…`): no pisan a las de sistema.
  const rows = await templateQuery(db).where("key", "in", [...keys]).execute();
  return new Map(rows.map((row) => [row.key, row]));
}

/** Los textos de una plantilla, ya traducidos si es de sistema: es lo que se copia a la tarea. */
export function templateTexts(row: TemplateRow, t: Translate): { title: string; description: string | null; checklist: ChecklistStep[]; supplies: string[] } {
  const steps = row.checklist as unknown as ChecklistStep[];
  if (!row.isSystem) return { title: row.title ?? row.key, description: row.description, checklist: steps, supplies: row.supplies };
  const base = `maintenance.systemTemplate.${row.key}`;
  return {
    title: t(`${base}.title`),
    description: null,
    checklist: steps.map(({ id }) => ({ id, text: t(`${base}.step.${id}`) })),
    supplies: row.supplies.map((supply) => t(`${base}.supply.${supply}`)),
  };
}
