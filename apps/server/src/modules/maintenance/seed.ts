import { SYSTEM_TEMPLATES } from "@fogarr/module-maintenance/domain/system-templates";
import { jsonb } from "@/core/db";
import type { SeedFn } from "@/core/kernel";

/** Identificador estable de una plantilla de sistema. */
export const systemTemplateId = (key: string): string => `sys_maintenance_${key}`;

/**
 * Plantillas de sistema (RF-MAN-23), idempotente y en cada arranque. No se guardan textos: se
 * traducen con `maintenance.systemTemplate.<key>`. De los consumibles se guarda su número de
 * orden, que es su clave. Usa el Kysely sin acotar: estas filas no son de ningún hogar.
 */
export const seedMaintenance: SeedFn = async ({ db }) => {
  for (const [index, template] of SYSTEM_TEMPLATES.entries()) {
    const data = {
      householdId: null,
      isSystem: true,
      key: template.key,
      title: null,
      description: null,
      checklist: jsonb(Array.from({ length: template.steps }, (_, step) => ({ id: `s${step + 1}` }))),
      assetCategoryKeys: [...template.assetCategoryKeys],
      supplies: Array.from({ length: template.supplies }, (_, supply) => `${supply + 1}`),
      recurrenceUnit: template.recurrence.unit,
      recurrenceEvery: template.recurrence.every,
      recurrenceAnchor: template.recurrence.anchor,
      suggestedMonth: template.suggestedMonth,
      requiresProfessional: template.requiresProfessional,
      icon: template.icon,
      sortOrder: (index + 1) * 100,
    };
    await db
      .insertInto("maintenance_task_template")
      .values({ id: systemTemplateId(template.key), ...data })
      .onConflict((conflict) => conflict.column("id").doUpdateSet({ ...data, updatedAt: new Date() }))
      .execute();
  }
};
