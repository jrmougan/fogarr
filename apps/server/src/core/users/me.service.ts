import type { Me } from "@fogarr/core/contract";
import { canCreateHouseholds, NotFoundError } from "@fogarr/core/kernel";
import { isSingleEmoji } from "@fogarr/core/lib/text";
import { getRootDb } from "@/core/db/root";
import { isActiveInstanceAdmin, readInstancePolicies } from "@/core/instance";
import type { Actor } from "@/core/kernel";

/**
 * Usuario de la sesión y hogares en los que es miembro ACTIVO (`contract.core.me.get`).
 * No hay contexto de hogar: se lee con el Kysely sin acotar y los dos filtros llevan el
 * `userId` del actor a mano.
 */
export async function getMe(actor: Actor): Promise<Me> {
  if (!actor.userId) throw new NotFoundError("Usuario no encontrado");
  const root = getRootDb();
  const user = await root
    .selectFrom("core_user")
    .select(["id", "name", "email", "image", "locale", "isInstanceAdmin"])
    .where("id", "=", actor.userId)
    .executeTakeFirst();
  if (!user) throw new NotFoundError("Usuario no encontrado");
  // Una clave de API limitada a un hogar solo ve ese.
  const scope = actor.apiKey?.householdId ?? null;
  const households = await root
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .where("m.userId", "=", actor.userId)
    .where("m.status", "=", "ACTIVE")
    .where("h.removalDueAt", "is", null)
    .$if(scope !== null, (query) => query.where("m.householdId", "=", scope as string))
    .select(["h.id", "h.name", "h.type", "h.status", "m.role"])
    .orderBy("h.createdAt", "asc")
    .orderBy("h.id", "asc")
    .execute();
  const { image, ...rest } = user;
  // Con una clave limitada a un hogar no se crean otros, diga lo que diga la instancia (RF-NUC-22).
  const { householdCreation } = await readInstancePolicies(root);
  const mayCreate = scope === null && canCreateHouseholds(householdCreation, await isActiveInstanceAdmin(actor.userId, root));
  return { ...rest, ...(await avatarOf(actor.userId, image)), households, canCreateHouseholds: mayCreate };
}

/**
 * `core_user.image` guarda un emoji o el `id` de un adjunto del hogar PERSONAL del usuario
 * (docs/spec/01-nucleo.md, apartado 4.1). Hacia fuera son dos campos: `image` (solo el
 * emoji) e `imageAttachment`. Un identificador que ya no corresponde a un adjunto vivo del
 * hogar personal del propio usuario se devuelve como «sin avatar».
 */
async function avatarOf(userId: string, image: string | null): Promise<Pick<Me, "image" | "imageAttachment">> {
  if (image === null) return { image: null, imageAttachment: null };
  if (isSingleEmoji(image)) return { image, imageAttachment: null };
  const attachment = await getRootDb()
    .selectFrom("core_attachment as a")
    .innerJoin("core_household as h", "h.id", "a.householdId")
    .innerJoin("core_member as m", "m.householdId", "h.id")
    .where("a.id", "=", image)
    .where("a.deletedAt", "is", null)
    .where("h.type", "=", "PERSONAL")
    .where("m.userId", "=", userId)
    .where("m.status", "=", "ACTIVE")
    .select(["a.id", "a.householdId"])
    .executeTakeFirst();
  return { image: null, imageAttachment: attachment ? { householdId: attachment.householdId, attachmentId: attachment.id } : null };
}
