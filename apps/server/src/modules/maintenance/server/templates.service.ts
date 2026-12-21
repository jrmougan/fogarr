import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import { suggestFirstDueDate } from "@fogarr/module-maintenance/domain/schedule";
import type { Template } from "@fogarr/module-maintenance/domain/types";
import { createId } from "@fogarr/core/lib/ids";
import { jsonb, type TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { todayOf } from "./common";
import { invalid, notFound, systemTemplateReadOnly } from "./errors";
import { withStepIds } from "./task-create";
import { checklistOf, loadTask, recurrenceColumns, recurrenceOf } from "./task-records";
import { TEMPLATE_COLUMNS, templateQuery, templateTexts, type TemplateRow } from "./template-records";

// Plantillas de tareas (RF-MAN-23 a RF-MAN-25). Las de sistema las siembra `seed.ts` y son de
// solo lectura; las del hogar solo las ve ese hogar.

type In = InferContractRouterInputs<typeof maintenanceContract>;
type Out = InferContractRouterOutputs<typeof maintenanceContract>;

/** Las del hogar van detrás de las de sistema. */
const OWN_SORT_ORDER = 100_000;

function toTemplate(ctx: HouseholdContext, row: TemplateRow, t: Translate): Template {
  const recurrence = recurrenceOf(row);
  return {
    id: row.id,
    key: row.key,
    isSystem: row.isSystem,
    ...templateTexts(row, t),
    assetCategoryKeys: row.assetCategoryKeys,
    recurrence,
    suggestedMonth: row.suggestedMonth,
    suggestedDueDate: suggestFirstDueDate({ suggestedMonth: row.suggestedMonth, recurrence }, todayOf(ctx)),
    estimatedMinutes: row.estimatedMinutes,
    requiresProfessional: row.requiresProfessional,
    icon: row.icon,
    sortOrder: row.sortOrder,
  };
}

export async function listTemplates(ctx: HouseholdContext, input: In["templates"]["list"], t: Translate): Promise<Out["templates"]["list"]> {
  const rows = await templateQuery(ctx.db).orderBy("sortOrder").orderBy("id").execute();
  const { assetCategoryKey } = input;
  const wanted = assetCategoryKey === undefined ? rows : rows.filter((row) => row.assetCategoryKeys.includes(assetCategoryKey));
  return { items: wanted.map((row) => toTemplate(ctx, row, t)), nextCursor: null };
}

/** Lo que se copia de una tarea o de otra plantilla: los textos, ya traducidos. */
async function baseOf(ctx: HouseholdContext, tx: TenantDb, input: In["templates"]["create"], t: Translate) {
  if (input.fromTaskId !== undefined && input.fromTemplateId !== undefined) throw invalid("fromTemplateId", "Elige una tarea o una plantilla, no las dos");
  if (input.fromTaskId !== undefined) {
    const task = await loadTask(tx, input.fromTaskId);
    const asset = task.assetId === null ? null : await tx.selectFrom("maintenance_asset").select("categoryKey").where("id", "=", task.assetId).executeTakeFirst();
    return {
      title: task.title,
      description: task.description,
      checklist: checklistOf(task),
      supplies: task.supplies,
      // `other` no dice nada del elemento: no serviría para sugerirla.
      assetCategoryKeys: asset && asset.categoryKey !== "other" ? [asset.categoryKey] : [],
      recurrence: recurrenceOf(task),
      suggestedMonth: null,
      estimatedMinutes: task.estimatedMinutes,
      requiresProfessional: task.requiresProfessional,
      icon: null,
    };
  }
  if (input.fromTemplateId !== undefined) {
    const row = await findTemplate(tx, input.fromTemplateId);
    return {
      ...templateTexts(row, t),
      assetCategoryKeys: row.assetCategoryKeys,
      recurrence: recurrenceOf(row),
      suggestedMonth: row.suggestedMonth,
      estimatedMinutes: row.estimatedMinutes,
      requiresProfessional: row.requiresProfessional,
      icon: row.icon,
    };
  }
  return { title: undefined, description: null, checklist: [], supplies: [], assetCategoryKeys: [], recurrence: null, suggestedMonth: null, estimatedMinutes: null, requiresProfessional: false, icon: null };
}

async function findTemplate(tx: TenantDb, templateId: string): Promise<TemplateRow> {
  const row = await templateQuery(tx).where("id", "=", templateId).executeTakeFirst();
  if (!row) throw notFound("Plantilla");
  return row;
}

export async function createTemplate(ctx: HouseholdContext, input: In["templates"]["create"], t: Translate): Promise<Out["templates"]["create"]> {
  requirePermission(ctx, "maintenance.template.manage");
  return ctx.db.transaction(async (tx) => {
    const base = await baseOf(ctx, tx, input, t);
    const title = input.title ?? base.title;
    if (title === undefined) throw invalid("title", "La plantilla necesita un título");
    const id = createId();
    const last = await tx.selectFrom("maintenance_task_template").select("sortOrder").where("isSystem", "=", false).orderBy("sortOrder", "desc").limit(1).executeTakeFirst();
    const row = await tx
      .insertInto("maintenance_task_template")
      .values({
        id,
        isSystem: false,
        key: `own_${id}`,
        title,
        description: input.description === undefined ? base.description : input.description,
        checklist: jsonb(withStepIds(input.checklist ?? base.checklist)),
        supplies: input.supplies ?? base.supplies,
        assetCategoryKeys: input.assetCategoryKeys ?? base.assetCategoryKeys,
        ...recurrenceColumns(input.recurrence === undefined ? base.recurrence : input.recurrence),
        suggestedMonth: input.suggestedMonth === undefined ? base.suggestedMonth : input.suggestedMonth,
        estimatedMinutes: input.estimatedMinutes === undefined ? base.estimatedMinutes : input.estimatedMinutes,
        requiresProfessional: input.requiresProfessional ?? base.requiresProfessional,
        icon: base.icon,
        sortOrder: (last?.sortOrder ?? OWN_SORT_ORDER) + 10,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returning(TEMPLATE_COLUMNS)
      .executeTakeFirstOrThrow();
    return toTemplate(ctx, row, t);
  });
}

/** La plantilla del hogar, bloqueada; 404 si no existe o es de otro hogar, 403 si es de sistema. */
async function lockOwnTemplate(tx: TenantDb, templateId: string): Promise<TemplateRow> {
  const row = await findTemplate(tx, templateId);
  if (row.isSystem) throw systemTemplateReadOnly();
  const locked = await templateQuery(tx).where("id", "=", templateId).where("isSystem", "=", false).forUpdate().executeTakeFirst();
  if (!locked) throw notFound("Plantilla");
  return locked;
}

export async function updateTemplate(ctx: HouseholdContext, input: In["templates"]["update"], t: Translate): Promise<Out["templates"]["update"]> {
  requirePermission(ctx, "maintenance.template.manage");
  return ctx.db.transaction(async (tx) => {
    const current = await lockOwnTemplate(tx, input.templateId);
    const row = await tx
      .updateTable("maintenance_task_template")
      .set({
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.checklist === undefined ? {} : { checklist: jsonb(withStepIds(input.checklist)) }),
        ...(input.supplies === undefined ? {} : { supplies: input.supplies }),
        ...(input.assetCategoryKeys === undefined ? {} : { assetCategoryKeys: input.assetCategoryKeys }),
        ...(input.recurrence === undefined ? {} : recurrenceColumns(input.recurrence)),
        ...(input.suggestedMonth === undefined ? {} : { suggestedMonth: input.suggestedMonth }),
        ...(input.estimatedMinutes === undefined ? {} : { estimatedMinutes: input.estimatedMinutes }),
        ...(input.requiresProfessional === undefined ? {} : { requiresProfessional: input.requiresProfessional }),
        updatedAt: ctx.now,
      })
      .where("id", "=", current.id)
      .returning(TEMPLATE_COLUMNS)
      .executeTakeFirstOrThrow();
    return toTemplate(ctx, row, t);
  });
}

/** Las tareas creadas con ella no cambian: son copias (RF-MAN-23 c). */
export async function removeTemplate(ctx: HouseholdContext, input: In["templates"]["remove"], _t: Translate): Promise<Out["templates"]["remove"]> {
  requirePermission(ctx, "maintenance.template.manage");
  return ctx.db.transaction(async (tx) => {
    const { id } = await lockOwnTemplate(tx, input.templateId);
    await tx.deleteFrom("maintenance_task_template").where("id", "=", id).execute();
    return { id, deleted: true as const };
  });
}
