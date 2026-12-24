import { isModuleId, ValidationError, type EntityRef } from "@fogarr/core/kernel";
import { canReadModuleEntity } from "@/core/document-access";
import type { HouseholdContext } from "@/core/kernel";
import { attachmentsConfig } from "./config";

/**
 * Entidades del NÚCLEO que admiten adjuntos. Las de los módulos las declara cada descriptor
 * (`entities[].attachable`).
 *
 *  - `user`: el avatar con imagen del perfil, en el hogar personal del usuario (RF-NUC-12).
 *  - `member`: la ficha de un miembro del hogar.
 *  - `household`: ficheros del hogar sin más datos.
 *  - `document`: los ficheros de un documento del archivador, con rol `document` (RF-NUC-76 b).
 */
export const CORE_ATTACHABLE_ENTITIES = ["user", "member", "household", "document"] as const;

function notAttachable(reason: "NOT_ATTACHABLE" | "ENTITY_NOT_FOUND"): ValidationError {
  return new ValidationError("La entidad no admite adjuntos o no es de este hogar", { field: "ref", reason });
}

async function coreEntityExists(ctx: HouseholdContext, ref: EntityRef): Promise<boolean> {
  switch (ref.entityType) {
    case "household":
      return ref.entityId === ctx.householdId;
    case "document":
      return (await ctx.db.selectFrom("core_document").select("id").where("id", "=", ref.entityId).executeTakeFirst()) !== undefined;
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
  // Con el módulo inactivo (o sin acceso a él, o sin el `readPermission` de la entidad) sus
  // entidades no existen para este miembro.
  if (!canReadModuleEntity(ctx, ref.moduleId, ref.entityType)) throw notAttachable("ENTITY_NOT_FOUND");
  const load = resolver(ref.moduleId, ref.entityType);
  if (!load) throw notAttachable("NOT_ATTACHABLE");
  const resolved = await (await load())(ctx, [ref.entityId]);
  if (!resolved.some((item) => item.id === ref.entityId)) throw notAttachable("ENTITY_NOT_FOUND");
}

/**
 * ¿Ve este miembro lo que cuelga de esta entidad, sin contar los documentos? Lo del núcleo,
 * siempre (ya es miembro del hogar); lo de un módulo, con el módulo activo y accesible y, si la
 * entidad declara `readPermission`, con ese permiso (RF-NUC-36, RF-NUC-71, RF-NUC-76 c). Un
 * documento (`core`/`document`) exige además poder leerlo: lo resuelve `attachments.service.ts`,
 * que necesita consultarlo.
 */
export function canSeeEntity(ctx: HouseholdContext, refModule: string, refType: string): boolean {
  if (refModule === "core") return true;
  return canReadModuleEntity(ctx, refModule, refType);
}

/** ¿Decide su módulo, entidad a entidad, qué miembros la ven? (`EntityDef.memberScoped`) */
function isMemberScoped(refModule: string, refType: string): boolean {
  return attachmentsConfig().descriptors.some((descriptor) => descriptor.id === refModule && descriptor.entities.some((entity) => entity.type === refType && entity.memberScoped));
}

/**
 * De estas entidades (sin documentos), las que ve el miembro. Además de `canSeeEntity`, a las que no ve
 * todo el hogar se les pregunta una a una a su resolutor: la foto de una lista privada no la ve quien no
 * ve la lista. Sin resolutor, no se ven.
 */
export async function seenEntities(ctx: HouseholdContext, refs: readonly EntityRef[]): Promise<EntityRef[]> {
  const candidates = refs.filter((ref) => canSeeEntity(ctx, ref.moduleId, ref.entityType));
  const scoped = new Map<string, string[]>();
  for (const { moduleId, entityType, entityId } of candidates) {
    if (!isMemberScoped(moduleId, entityType)) continue;
    const key = `${moduleId}:${entityType}`;
    scoped.set(key, [...(scoped.get(key) ?? []), entityId]);
  }
  if (scoped.size === 0) return candidates;
  const seen = new Set<string>();
  for (const [key, ids] of scoped) {
    const [moduleId = "", entityType = ""] = key.split(":");
    const load = isModuleId(moduleId) ? attachmentsConfig().resolver(moduleId, entityType) : undefined;
    if (load) for (const { id } of await (await load())(ctx, [...new Set(ids)])) seen.add(`${key}:${id}`);
  }
  return candidates.filter((ref) => !isMemberScoped(ref.moduleId, ref.entityType) || seen.has(`${ref.moduleId}:${ref.entityType}:${ref.entityId}`));
}

/**
 * ¿Está en algo que su módulo enseña solo a algunos, y a este miembro no? Con el módulo desactivado no se
 * sabe: cuenta como que sí, salvo para quien lo subió (`own`).
 */
export async function isHiddenFromMember(ctx: HouseholdContext, refs: readonly EntityRef[], own: boolean): Promise<boolean> {
  const scoped = refs.filter((ref) => isMemberScoped(ref.moduleId, ref.entityType) && (!own || canSeeEntity(ctx, ref.moduleId, ref.entityType)));
  return scoped.length > 0 && (await seenEntities(ctx, scoped)).length === 0;
}

/** ¿Es un documento del archivador? Sus ficheros siguen la regla de lectura del documento. */
export const isDocumentRef = (refModule: string, refType: string) => refModule === "core" && refType === "document";
