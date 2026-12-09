import { ValidationError, type EntityRef } from "@fogarr/core/kernel";
import { getAttachment, link, listFor, remove, unlink } from "@/core/attachments";
import { getRootDb } from "@/core/db/root";
import type { HouseholdContext } from "@/core/kernel";

// Avatar con imagen del perfil (docs/spec/01-nucleo.md, RF-NUC-12): primer consumidor del
// servicio de adjuntos. La imagen es un adjunto del hogar PERSONAL del usuario, enlazado a
// la entidad `core`/`user`/<userId> con el papel `avatar`. Al vivir en el hogar personal,
// solo la ve su dueño.

const avatarRef = (userId: string): EntityRef => ({ moduleId: "core", entityType: "user", entityId: userId });

/** `id` del hogar personal del usuario, o `null` si no lo tiene. */
export async function personalHouseholdIdOf(userId: string): Promise<string | null> {
  const row = await getRootDb()
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .where("m.userId", "=", userId)
    .where("m.status", "=", "ACTIVE")
    .where("h.type", "=", "PERSONAL")
    .select("h.id")
    .orderBy("h.createdAt", "asc")
    .executeTakeFirst();
  return row?.id ?? null;
}

/**
 * Enlaza como avatar un adjunto que el PROPIO usuario ha subido a su hogar personal y borra
 * el avatar anterior. `ctx` es el contexto de ese hogar. Falla con 404 si el adjunto no es
 * de ese hogar y con 422 si no es una imagen o lo subió otra persona.
 */
export async function setAvatarImage(ctx: HouseholdContext, userId: string, attachmentId: string): Promise<void> {
  const ref = avatarRef(userId);
  const attachment = await getAttachment(ctx, attachmentId);
  if (!attachment.hasThumb) throw new ValidationError("El avatar debe ser una imagen", { field: "imageAttachmentId" });
  if (attachment.uploadedByMemberId !== ctx.member.id) throw new ValidationError("El avatar debe ser una imagen propia", { field: "imageAttachmentId" });
  const previous = await listFor(ctx, ref, "avatar");
  await link(ctx, attachment.id, ref, "avatar");
  for (const old of previous) {
    if (old.id === attachment.id) continue;
    await unlink(ctx, old.id, ref);
    await remove(ctx, old.id);
  }
}

/** Quita el avatar con imagen: desenlaza y borra el adjunto (deja de poder descargarse). */
export async function clearAvatarImage(ctx: HouseholdContext, userId: string): Promise<void> {
  const ref = avatarRef(userId);
  for (const old of await listFor(ctx, ref, "avatar")) {
    await unlink(ctx, old.id, ref);
    await remove(ctx, old.id);
  }
}
