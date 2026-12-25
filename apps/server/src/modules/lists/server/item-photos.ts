import { NotFoundError, type EntityRef } from "@fogarr/core/kernel";
import { discard, getAttachment, goneAttachments, link } from "@/core/attachments";
import type { TenantDb } from "@/core/db";
import type { EventHandler, HouseholdContext } from "@/core/kernel";
import { recordChanges } from "@/core/sync";
import { itemChanges, listChange } from "./changes";
import { invalidInput } from "./errors";

// Foto de un elemento (docs/spec/03-listas.md, RF-LIS-28). El fichero y el enlace (papel `photo`) son del
// núcleo, que se la enseña solo a quien ve la lista (`memberScoped` en el descriptor);
// `lists_item.photoAttachmentId` es el puntero que viaja con el elemento. Los dos se escriben juntos.

const itemRef = (itemId: string): EntityRef => ({ moduleId: "lists", entityType: "listItem", entityId: itemId });

/** Cambia la foto de un elemento de una lista ya bloqueada: enlaza la nueva y suelta la anterior. */
export async function replacePhoto(ctx: HouseholdContext, tx: TenantDb, item: { id: string; photoAttachmentId: string | null }, next: string | null): Promise<void> {
  const inside = { ...ctx, db: tx };
  if (next !== null) {
    // No existe, es de otro hogar, no la puede ver o no es una imagen: la misma respuesta.
    const attachment = await getAttachment(inside, next).catch((error: unknown) => {
      if (error instanceof NotFoundError) return null;
      throw error;
    });
    if (!attachment?.mimeType.startsWith("image/")) throw invalidInput("INVALID_PHOTO", "La foto no es válida", { field: "photoAttachmentId" });
    await link(inside, next, itemRef(item.id), "photo");
  }
  if (item.photoAttachmentId !== null) await discard(inside, item.photoAttachmentId, itemRef(item.id));
}

/** Suelta las fotos de unos elementos que se borran (CA2); sin otro enlace quedan borradas, y no a la vista de quien administra. */
export async function releasePhotos(ctx: HouseholdContext, tx: TenantDb, items: ReadonlyArray<{ id: string; photoAttachmentId: string | null }>): Promise<void> {
  const inside = { ...ctx, db: tx };
  for (const item of items) if (item.photoAttachmentId !== null) await discard(inside, item.photoAttachmentId, itemRef(item.id));
}

/** Quita de los elementos las fotos que ya no existen en el núcleo. Idempotente. */
async function dropGonePhotos(source: { db: TenantDb; now: Date }, attachmentIds: readonly string[]): Promise<void> {
  await source.db.transaction(async (tx) => {
    const gone = [...(await goneAttachments({ db: tx }, attachmentIds))];
    if (gone.length === 0) return;
    // Primero las listas y en un orden fijo, como en los servicios.
    const lists = await tx
      .selectFrom("lists_list")
      .select(["id", "visibility", "ownerMemberId", "createdByMemberId", "sharedWithMemberIds"])
      .where("id", "in", (eb) => eb.selectFrom("lists_item").select("listId").where("photoAttachmentId", "in", gone))
      .orderBy("id")
      .forUpdate()
      .execute();
    if (lists.length === 0) return;
    const ids = lists.map((list) => list.id);
    const items = await tx.updateTable("lists_item").set({ photoAttachmentId: null, updatedAt: source.now }).where("photoAttachmentId", "in", gone).where("listId", "in", ids).returning(["id", "listId"]).execute();
    if (items.length === 0) return;
    const touched = lists.filter((list) => items.some((item) => item.listId === list.id));
    await tx.updateTable("lists_list").set((eb) => ({ revision: eb("revision", "+", 1) })).where("id", "in", touched.map((list) => list.id)).execute();
    await recordChanges(tx, source, touched.flatMap((list) => [listChange(list), ...itemChanges(items.filter((item) => item.listId === list.id).map((item) => item.id), "UPSERT", list)]));
  });
}

/** Suscriptor de `core.attachment.deleted`: la foto se ha borrado en el núcleo. */
export const onAttachmentDeleted: EventHandler = async (delivery) => {
  const { attachmentId } = delivery.payload as { attachmentId: string };
  await dropGonePhotos(delivery, [attachmentId]);
};

/** Al activar el módulo: las que se borraron mientras estaba desactivado, cuyos avisos no se entregan. */
export async function releaseMissedPhotos(source: { db: TenantDb; now: Date }): Promise<void> {
  const rows = await source.db.selectFrom("lists_item").select("photoAttachmentId").distinct().where("photoAttachmentId", "is not", null).execute();
  await dropGonePhotos(source, rows.flatMap((row) => row.photoAttachmentId ?? []));
}
