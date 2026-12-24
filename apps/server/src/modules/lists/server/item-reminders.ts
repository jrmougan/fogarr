import type { EntityRef } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { LIST_TYPE_CAPABILITIES } from "@fogarr/module-lists/domain/list-types";
import { canAccessList } from "@fogarr/module-lists/domain/visibility";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { cancelForAllFrom, completeFrom, forgetClosedFrom, lockSeries, pendingOfType, upsertFrom, type ReminderRecord, type ReminderSource } from "@/core/reminders";
import type { ItemRow, ListRow } from "./lists.repo";

// Recordatorio de una tarea con fecha (docs/spec/03-listas.md, RF-LIS-23 y apartado 8.1). Sigue al
// elemento en la MISMA transacción: su fila manda. Se declara sin pasar por los permisos de recordatorios,
// que quien solo marca no tiene. Quién lo ve lo decide el núcleo con la visibilidad de la lista.

export const TODO_REMINDER_KIND = "lists.todo";
export const itemReminderKey = (itemId: string) => `lists.item:${itemId}`;

const TYPE = { moduleId: "lists", entityType: "listItem" } as const;
const itemRef = (itemId: string): EntityRef => ({ ...TYPE, entityId: itemId });

export type TxSource = ReminderSource & { db: TenantDb };
export const reminderSource = (ctx: HouseholdContext, tx: TenantDb): TxSource => ({ householdId: ctx.householdId, db: tx, actor: { kind: ctx.actor.kind, memberId: ctx.member.id }, now: ctx.now });

type Item = Pick<ItemRow, "id" | "name" | "dueDate" | "isChecked" | "assignedToMemberId">;
type Step = { kind: "upsert"; item: Item; dueDate: PlainDate; assignees: string[] } | { kind: "complete"; reminder: ReminderRecord } | { kind: "cancel"; itemId: string };

/** Qué falta para que los recordatorios digan lo mismo que las filas. Lo que ya está bien no se toca. */
function stepsFor(list: ListRow, items: readonly Item[], pending: readonly ReminderRecord[]): Step[] {
  const byItem = new Map(pending.map((reminder) => [reminder.ref?.entityId, reminder]));
  return items.flatMap((item): Step[] => {
    const reminder = byItem.get(item.id);
    if (list.archivedAt !== null || item.dueDate === null) return reminder ? [{ kind: "cancel", itemId: item.id }] : [];
    if (item.isChecked) return reminder ? [{ kind: "complete", reminder }] : [];
    const assignees = item.assignedToMemberId !== null && canAccessList(item.assignedToMemberId, list) ? [item.assignedToMemberId] : [];
    const isCurrent = reminder?.title === item.name && reminder.dueDate === item.dueDate && reminder.assigneeMemberIds.join() === assignees.join();
    return isCurrent ? [] : [{ kind: "upsert", item, dueDate: item.dueDate, assignees }];
  });
}

/**
 * Deja el recordatorio de cada uno de esos elementos como le toca según su fila (RF-LIS-23). `source.db`
 * es la transacción de quien escribe, con la lista ya bloqueada, después de sus escrituras y antes de
 * `recordChanges`. `isUndone`: se acaban de desmarcar, así que el que se dio por hecho vuelve a estar pendiente.
 */
export async function syncItemReminders(source: TxSource, list: ListRow, itemIds: readonly string[], options: { isUndone?: boolean } = {}): Promise<void> {
  if (itemIds.length === 0 || !LIST_TYPE_CAPABILITIES[list.type].dueDate) return;
  const { db: tx } = source;
  const items = await tx.selectFrom("lists_item").select(["id", "name", "dueDate", "isChecked", "assignedToMemberId"]).where("listId", "=", list.id).where("id", "in", [...itemIds]).orderBy("id").execute();
  const ids = items.map((item) => item.id);
  const plan = async () => stepsFor(list, items, await pendingOfType(tx, TYPE, ids));
  // La mayoría de las escrituras no tocan ninguna fecha: no esperan al turno de los recordatorios.
  if ((await plan()).length === 0) return;
  await lockSeries(tx);
  // Con el turno tomado: alguien pudo cerrar u omitir uno entretanto.
  const steps = await plan();
  const wanted = [...new Set(steps.flatMap((step) => (step.kind === "upsert" ? step.assignees : [])))];
  // Quien ha salido sigue asignado hasta que se procese su baja; el núcleo no lo admitiría.
  const active = wanted.length === 0 ? [] : await tx.selectFrom("core_member").select("id").where("id", "in", wanted).where("status", "=", "ACTIVE").execute();
  for (const step of steps) {
    if (step.kind === "complete") await completeFrom(source, step.reminder.id);
    if (step.kind !== "upsert") continue;
    await upsertFrom(source, {
      ref: itemRef(step.item.id),
      kind: TODO_REMINDER_KIND,
      dedupeKey: itemReminderKey(step.item.id),
      title: step.item.name,
      dueDate: step.dueDate,
      assigneeMemberIds: step.assignees.filter((id) => active.some((row) => row.id === id)),
      ...(options.isUndone ? { isUndone: true } : {}),
    });
  }
  await cancelItemReminders(source, steps.flatMap((step) => (step.kind === "cancel" ? [step.itemId] : [])));
}

/** Los elementos se borran: sus recordatorios pendientes, también. */
export const cancelItemReminders = (source: TxSource, itemIds: readonly string[]): Promise<void> => cancelForAllFrom(source, TYPE, itemIds);

/** Los de la lista entera: ha cambiado quién la ve, se archiva o se restaura. */
export async function syncListReminders(source: TxSource, list: ListRow): Promise<void> {
  if (!LIST_TYPE_CAPABILITIES[list.type].dueDate) return;
  const dated = await source.db.selectFrom("lists_item").select("id").where("listId", "=", list.id).where("dueDate", "is not", null).execute();
  await syncItemReminders(source, list, dated.map((item) => item.id));
}

/**
 * Alguien va a ver una lista que antes no veía: lo ya cerrado de sus tareas (cómo se llamaban, para cuándo
 * eran, quién las hizo) es de cuando no la veía (RF-LIS-26). Después de `syncListReminders`.
 */
export async function forgetClosedReminders(source: TxSource, list: ListRow): Promise<void> {
  if (!LIST_TYPE_CAPABILITIES[list.type].dueDate) return;
  const items = await source.db.selectFrom("lists_item").select(["id", "name", "dueDate"]).where("listId", "=", list.id).orderBy("id").execute();
  await forgetClosedFrom(source, TYPE, items.map((item) => ({ entityId: item.id, title: item.name, dueDate: item.dueDate })));
}
