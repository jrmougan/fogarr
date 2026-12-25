import { canAccessList } from "@fogarr/module-lists/domain/visibility";
import type { TenantDb } from "@/core/db";
import { logger, type HouseholdContext } from "@/core/kernel";
import { notify, notifyFrom, type NotifySource } from "@/core/notifications";
import { listRef } from "./access";
import type { ListRow, RecurrenceRow } from "./lists.repo";

// Avisos de Listas (docs/spec/03-listas.md, RF-LIS-22 CA7, RF-LIS-26 CA2, RF-LIS-29 y apartado 8.5), en la transacción
// de quien escribe y con la lista BLOQUEADA. Nadie recibe el de lo que ha hecho uno mismo, y ninguno
// lleva nombres de elementos. El núcleo descarta a quien no tiene cuenta o no ve la lista.

const ASSIGNED = "lists.item.assigned";
/** Como mucho un aviso de asignación por lista, autor y destinatario en este tiempo (RF-LIS-29 CA1). */
export const ASSIGNED_WINDOW_MS = 10 * 60_000;

const paramsOf = (ctx: HouseholdContext, list: Pick<ListRow, "name">) => ({ listName: list.name, actorName: { member: ctx.member.id } });

/** A quienes se acaba de incluir. `list` ya lleva su revisión nueva: quitar a alguien y volver a incluirlo es otro aviso. */
export async function notifyListShared(ctx: HouseholdContext, tx: TenantDb, list: Pick<ListRow, "id" | "name" | "revision">, memberIds: readonly string[]): Promise<void> {
  const recipients = memberIds.filter((id) => id !== ctx.member.id);
  if (recipients.length === 0) return;
  await notify(
    ctx,
    {
      type: "lists.list.shared",
      recipients,
      titleKey: "lists.notifications.listShared.title",
      bodyKey: "lists.notifications.listShared.body",
      params: paramsOf(ctx, list),
      ref: listRef(list.id),
      dedupeKey: `lists:list:${list.id}:shared:${list.revision}`,
    },
    { tx },
  );
}

/**
 * A quienes se acaba de asignar algo. Mirar los avisos recientes basta para no repetir, porque la lista
 * bloqueada pone en fila las asignaciones; la ventana de la clave solo distingue un aviso del siguiente.
 */
export async function notifyItemsAssigned(ctx: HouseholdContext, tx: TenantDb, list: Pick<ListRow, "id" | "name">, assigneeIds: readonly (string | null)[]): Promise<void> {
  const wanted = [...new Set(assigneeIds)].filter((id): id is string => id !== null && id !== ctx.member.id);
  if (wanted.length === 0) return;
  const prefix = `lists:list:${list.id}:assigned:${ctx.member.id}:`;
  const recent = await tx
    .selectFrom("core_notification")
    .select("recipientMemberId")
    .where("recipientMemberId", "in", wanted)
    .where("type", "=", ASSIGNED)
    .where("dedupeKey", "like", `${prefix}%`)
    .where("createdAt", ">", new Date(ctx.now.getTime() - ASSIGNED_WINDOW_MS))
    .execute();
  const recipients = wanted.filter((id) => !recent.some((row) => row.recipientMemberId === id));
  if (recipients.length === 0) return;
  await notify(
    ctx,
    {
      type: ASSIGNED,
      recipients,
      titleKey: "lists.notifications.itemAssigned.title",
      bodyKey: "lists.notifications.itemAssigned.body",
      params: paramsOf(ctx, list),
      ref: listRef(list.id),
      dedupeKey: `${prefix}${Math.floor(ctx.now.getTime() / ASSIGNED_WINDOW_MS)}`,
    },
    { tx },
  );
}

/**
 * Una lista que se repite no tenía sitio para su plantilla y ese día no se ha añadido nada (RF-LIS-22 CA7). Se
 * avisa a UNA persona: quien puso la repetición o, si ya no está o no ve la lista, quien creó la lista. Uno por
 * fecha: va en la transacción que mueve la fecha y la clave la lleva.
 */
export async function notifyRecurrenceFull(source: NotifySource, list: ListRow, rule: Pick<RecurrenceRow, "createdByMemberId" | "nextRunDate">, templateId: string): Promise<void> {
  const candidates = [rule.createdByMemberId, list.createdByMemberId].filter((id): id is string => id !== null && canAccessList(id, list));
  const reachable = candidates.length === 0 ? [] : await source.db.selectFrom("core_member").select("id").where("id", "in", candidates).where("status", "=", "ACTIVE").where("userId", "is not", null).execute();
  const recipient = candidates.find((id) => reachable.some((row) => row.id === id));
  if (recipient === undefined) {
    logger.warn({ householdId: source.householdId, listId: list.id }, "una lista que se repite está llena y no queda a quién avisar");
    return;
  }
  const template = await source.db.selectFrom("lists_template").select("name").where("id", "=", templateId).executeTakeFirstOrThrow();
  await notifyFrom(source, {
    type: "lists.recurrence.full",
    recipients: [recipient],
    titleKey: "lists.notifications.recurrenceFull.title",
    bodyKey: "lists.notifications.recurrenceFull.body",
    params: { listName: list.name, templateName: template.name },
    ref: listRef(list.id),
    dedupeKey: `lists:list:${list.id}:full:${rule.nextRunDate}`,
  });
}
