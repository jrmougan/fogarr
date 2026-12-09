import { isModuleId, ValidationError, type EntityRef } from "@fogarr/core/kernel";
import type { HouseholdContext } from "@/core/kernel";
import { attachmentsConfig } from "./config";

/**
 * Entidades del NÚCLEO que admiten adjuntos. Las de los módulos las declara cada descriptor
 * (`entities[].attachable`).
 *
 *  - `user`: el avatar con imagen del perfil, en el hogar personal del usuario (RF-NUC-12).
 *  - `member`: la ficha de un miembro del hogar.
 *  - `household`: los documentos generales del hogar (RF-NUC-76, v1).
 */
export const CORE_ATTACHABLE_ENTITIES = ["user", "member", "household"] as const;

function notAttachable(reason: "NOT_ATTACHABLE" | "ENTITY_NOT_FOUND"): ValidationError {
  return new ValidationError("La entidad no admite adjuntos o no es de este hogar", { field: "ref", reason });
}

async function coreEntityExists(ctx: HouseholdContext, ref: EntityRef): Promise<boolean> {
  switch (ref.entityType) {
    case "household":
      return ref.entityId === ctx.householdId;
    case "member":
      return (await ctx.db.selectFrom("core_member").select("id").where("id", "=", ref.entityId).executeTakeFirst()) !== undefined;
    case "user":
      // Un usuario «es del hogar» si tiene en él un miembro activo.
      return (
        (await ctx.db
          .selectFrom("core_member")
          .select("id")
          .where("userId", "=", ref.entityId)
          .where("status", "=", "ACTIVE")
          .executeTakeFirst()) !== undefined
      );
    default:
      return false;
  }
}

/**
 * Comprueba que a `ref` se le puede enlazar un adjunto (RF-NUC-72): la entidad declara
 * `attachable: true` Y pertenece a ESTE hogar. Lanza 422 en cualquier otro caso. La
 * pertenencia de una entidad de módulo la decide su resolutor, que consulta con `ctx.db`:
 * una entidad de otro hogar no se resuelve.
 */
export async function assertAttachable(ctx: HouseholdContext, ref: EntityRef): Promise<void> {
  if (ref.moduleId === "core") {
    if (!(CORE_ATTACHABLE_ENTITIES as readonly string[]).includes(ref.entityType)) throw notAttachable("NOT_ATTACHABLE");
    if (!(await coreEntityExists(ctx, ref))) throw notAttachable("ENTITY_NOT_FOUND");
    return;
  }
  const { descriptors, resolver } = attachmentsConfig();
  if (!isModuleId(ref.moduleId)) throw notAttachable("NOT_ATTACHABLE");
  const entity = descriptors.find((descriptor) => descriptor.id === ref.moduleId)?.entities.find((candidate) => candidate.type === ref.entityType);
  if (!entity?.attachable) throw notAttachable("NOT_ATTACHABLE");
  // Con el módulo inactivo (o sin acceso a él) sus entidades no existen para este miembro.
  if (!ctx.canAccessModule(ref.moduleId)) throw notAttachable("ENTITY_NOT_FOUND");
  const load = resolver(ref.moduleId, ref.entityType);
  if (!load) throw notAttachable("NOT_ATTACHABLE");
  const resolved = await (await load())(ctx, [ref.entityId]);
  if (!resolved.some((item) => item.id === ref.entityId)) throw notAttachable("ENTITY_NOT_FOUND");
}

/**
 * ¿Ve este miembro lo que cuelga de una entidad de ese propietario? Lo del núcleo, siempre
 * (ya es miembro del hogar); lo de un módulo, solo con el módulo activo y accesible
 * (RF-NUC-36, RF-NUC-71).
 */
export function canSeeEntitiesOf(ctx: HouseholdContext, refModule: string): boolean {
  if (refModule === "core") return true;
  return isModuleId(refModule) && ctx.canAccessModule(refModule);
}
