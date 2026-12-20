import type { EntityResolveInput, Page, ResolvedEntity } from "@fogarr/core/contract";
import { entityRefKey, isModuleId, type EntityRef, type ModuleDescriptor, type ModuleId } from "@fogarr/core/kernel";
import { resolveContacts } from "@/core/contacts";
import { resolveDocuments } from "@/core/documents";
import type { EntityResolver, HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";

// Resolver entidades para los clientes (docs/spec/01-nucleo.md, RF-NUC-164): título, icono
// y ruta de cada `EntityRef`, para pintar procedencias, destinos de notificación y enlaces
// entre módulos sin que un módulo importe a otro.

/**
 * Lo que el servicio necesita del arranque. El núcleo no importa módulos: `src/bootstrap.ts`
 * le entrega los descriptores y los resolutores de entidades del registro.
 */
export interface EntitiesConfig {
  descriptors: readonly ModuleDescriptor[];
  /** Resolutor de un tipo de entidad de un módulo (`ServerModuleManifest.resolvers`). */
  resolver(moduleId: ModuleId, entityType: string): (() => Promise<EntityResolver>) | undefined;
}

let current: EntitiesConfig | null = null;

/** La llama `src/bootstrap.ts` una vez. */
export function configureEntities(config: EntitiesConfig): void {
  current = config;
}

function entitiesConfig(): EntitiesConfig {
  if (!current) throw new Error("El servicio de entidades no está configurado (falta `configureEntities` en el arranque)");
  return current;
}

type Resolved = Omit<ResolvedEntity, "ref"> & { id: string };

/**
 * Entidades del núcleo que se resuelven: los miembros del hogar (también los que ya salieron: su
 * nombre sigue en el historial), los contactos de la agenda (RF-NUC-165) y los documentos del
 * archivador que el miembro puede leer (RF-NUC-76).
 */
async function resolveCore(ctx: HouseholdContext, entityType: string, ids: string[]): Promise<Resolved[]> {
  if (entityType === "contact") {
    return (await resolveContacts(ctx, ids)).map((item) => ({ ...item, icon: "Contact", href: `/h/${ctx.householdId}${item.href}` }));
  }
  if (entityType === "document") {
    return (await resolveDocuments(ctx, ids)).map((item) => ({ ...item, icon: "FileText", href: `/h/${ctx.householdId}${item.href}` }));
  }
  if (entityType !== "member") return [];
  const rows = await ctx.db.selectFrom("core_member").select(["id", "displayName"]).where("id", "in", ids).execute();
  return rows.map((row) => ({ id: row.id, title: row.displayName, icon: "User", href: `/h/${ctx.householdId}/settings/members` }));
}

async function resolveModule(ctx: HouseholdContext, moduleId: ModuleId, entityType: string, ids: string[]): Promise<Resolved[]> {
  const { descriptors, resolver } = entitiesConfig();
  // Con el módulo inactivo (o sin acceso a él) sus entidades no existen para este miembro.
  if (!ctx.canAccessModule(moduleId)) return [];
  const entity = descriptors.find((descriptor) => descriptor.id === moduleId)?.entities.find((candidate) => candidate.type === entityType);
  const load = resolver(moduleId, entityType);
  if (!entity || !load) return [];
  // El resolutor del módulo aplica su propia visibilidad con `ctx`: lo que no devuelve, no se ve.
  const wanted = new Set(ids);
  const resolved = (await (await load())(ctx, ids)).filter((item) => wanted.has(item.id));
  return resolved.map((item) => ({
    id: item.id,
    title: item.title,
    ...(item.subtitle === undefined ? {} : { subtitle: item.subtitle }),
    icon: item.icon ?? entity.icon,
    href: `/h/${ctx.householdId}${item.href ?? entity.href(item.id)}`,
  }));
}

/**
 * `contract.core.entities.resolve`: una entrada por cada referencia que EXISTE en el hogar y
 * que el miembro puede ver, en el orden en que se pidieron y sin repetidas. Las que no
 * existen, las de un módulo inactivo o sin acceso, las de un tipo desconocido y las de otro
 * hogar se omiten sin error ni rastro: la respuesta no distingue un caso de otro.
 */
export async function resolveEntities(ctx: HouseholdContext, input: EntityResolveInput): Promise<Page<ResolvedEntity>> {
  requirePermission(ctx, "core.household.read");
  const refs = new Map<string, EntityRef>();
  for (const ref of input.refs) refs.set(entityRefKey(ref), ref);

  const groups = new Map<string, { moduleId: EntityRef["moduleId"]; entityType: string; ids: string[] }>();
  for (const ref of refs.values()) {
    const key = `${ref.moduleId}:${ref.entityType}`;
    const group = groups.get(key) ?? { moduleId: ref.moduleId, entityType: ref.entityType, ids: [] };
    group.ids.push(ref.entityId);
    groups.set(key, group);
  }

  const found = new Map<string, ResolvedEntity>();
  for (const group of groups.values()) {
    const resolved =
      group.moduleId === "core"
        ? await resolveCore(ctx, group.entityType, group.ids)
        : isModuleId(group.moduleId)
          ? await resolveModule(ctx, group.moduleId, group.entityType, group.ids)
          : [];
    for (const { id, ...rest } of resolved) {
      const ref = { moduleId: group.moduleId, entityType: group.entityType, entityId: id };
      found.set(entityRefKey(ref), { ref, ...rest });
    }
  }
  const items = [...refs.keys()].flatMap((key) => {
    const item = found.get(key);
    return item ? [item] : [];
  });
  return { items, nextCursor: null };
}
