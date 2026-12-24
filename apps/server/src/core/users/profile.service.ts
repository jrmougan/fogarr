import type { Me, MeUpdateInput } from "@fogarr/core/contract";
import { NotFoundError, ValidationError } from "@fogarr/core/kernel";
import { isSingleEmoji } from "@fogarr/core/lib/text";
import { getRootDb } from "@/core/db/root";
import type { Actor, HouseholdContext } from "@/core/kernel";
import { clearAvatarImage, personalHouseholdIdOf, setAvatarImage } from "./avatar.service";
import { getMe } from "./me.service";

export interface UpdateMeOptions {
  now: Date;
  /** Contexto de un hogar del actor: el avatar con imagen es un adjunto de su hogar personal. */
  householdContext?: (householdId: string) => Promise<HouseholdContext>;
}

/**
 * Perfil de la cuenta del actor (`contract.core.me.update`, RF-NUC-12). No hay contexto de
 * hogar: se escribe con el Kysely sin acotar y TODA sentencia lleva el `userId` del actor,
 * que sale de la sesión y nunca de la entrada: no existe forma de nombrar la cuenta de otro.
 *
 * Solo se escriben `name`, `image` (un emoji, o el `id` del adjunto del avatar) y `locale`.
 * El correo, `isInstanceAdmin` y `disabledAt` no están en la entrada (el contrato descarta
 * cualquier otro campo) ni en el `UPDATE`.
 *
 * El avatar es un emoji (`image`) o una imagen (`imageAttachmentId`: un adjunto que el
 * propio usuario ha subido a su hogar personal). Cambiar de uno a otro, o quitarlo, borra
 * el adjunto anterior.
 *
 * Con `applyNameToHouseholds`, el nombre nuevo pasa también a los miembros ACTIVOS del
 * usuario en hogares no archivados (un hogar archivado no admite escrituras, RF-NUC-25),
 * en la misma transacción. Sin ello, los miembros conservan su nombre.
 */
export async function updateMe(actor: Actor, input: MeUpdateInput, options: UpdateMeOptions): Promise<Me> {
  const userId = actor.userId;
  if (!userId) throw new NotFoundError("Usuario no encontrado");
  const { now } = options;
  const image = await resolveAvatar(userId, input, options);
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      const updated = await trx
        .updateTable("core_user")
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(image === undefined ? {} : { image }),
          ...(input.locale === undefined ? {} : { locale: input.locale }),
          updatedAt: now,
        })
        .where("id", "=", userId)
        .returning("id")
        .executeTakeFirst();
      if (!updated) throw new NotFoundError("Usuario no encontrado");
      if (input.name === undefined || !input.applyNameToHouseholds) return;
      await trx
        .updateTable("core_member")
        .set({ displayName: input.name, updatedAt: now })
        .where("userId", "=", userId)
        .where("status", "=", "ACTIVE")
        .where("householdId", "in", (query) => query.selectFrom("core_household").select("id").where("status", "!=", "ARCHIVED").where("removalDueAt", "is", null))
        .execute();
    });
  return getMe(actor);
}

/**
 * Aplica el cambio de avatar a los adjuntos y devuelve el valor nuevo de `core_user.image`
 * (`undefined` si no cambia): el emoji, el `id` del adjunto, o `null`.
 */
async function resolveAvatar(userId: string, input: MeUpdateInput, options: UpdateMeOptions): Promise<string | null | undefined> {
  if (input.image === undefined && input.imageAttachmentId === undefined) return undefined;
  const personalId = await personalHouseholdIdOf(userId);
  const ctx = personalId && options.householdContext ? await options.householdContext(personalId) : null;

  if (typeof input.imageAttachmentId === "string") {
    if (!ctx) throw new ValidationError("No hay hogar personal en el que guardar la imagen", { field: "imageAttachmentId" });
    await setAvatarImage(ctx, userId, input.imageAttachmentId);
    return input.imageAttachmentId;
  }
  // Emoji nuevo, o quitar el avatar: la imagen anterior, si la había, se borra.
  if (ctx) await clearAvatarImage(ctx, userId);
  if (input.image !== undefined) return input.image;
  // Solo `imageAttachmentId: null`: quita la imagen y respeta el emoji que hubiera.
  const current = await getRootDb().selectFrom("core_user").select("image").where("id", "=", userId).executeTakeFirst();
  return current?.image && isSingleEmoji(current.image) ? undefined : null;
}
