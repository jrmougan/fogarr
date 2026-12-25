import type { Expression, ExpressionBuilder, SqlBool } from "kysely";
import type { EntityRef, ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";
import type { TenantDatabase, TenantDb } from "@/core/db";
import type { EntityVisibility, VisibilityProvider } from "@/core/kernel";

// Qué miembros ven cada entidad cuando un módulo tiene entidades que no ve todo el hogar (una lista
// privada; `EntityDef.memberScoped`). El núcleo no sabe de quién es cada una: se lo pregunta al módulo
// (`providers.visibility`). Es el ÚNICO mecanismo para lo que CUELGA de ellas: actividad,
// recordatorios (lista, agenda, búsqueda, MCP, acciones), avisos (bandeja, push, correo) y turnos.
//
// Es otra pregunta que la de `@/core/document-access`, que decide por el TIPO de entidad y el permiso;
// se aplican las dos. Falla en cerrado: una entidad `memberScoped` sin regla no la ve nadie.

export interface EntityVisibilityConfig {
  descriptors: readonly ModuleDescriptor[];
  /** Los `providers.visibility` del registro, por módulo. */
  visibility: ReadonlyArray<{ moduleId: ModuleId; provider: () => Promise<VisibilityProvider> }>;
}

let current: EntityVisibilityConfig | null = null;

/** La llama `src/bootstrap.ts` una vez. El núcleo no importa módulos. */
export function configureEntityVisibility(config: EntityVisibilityConfig): void {
  current = config;
}

export interface VisibilityRule {
  moduleId: ModuleId;
  entityType: string;
  /** `null`: el módulo dice que no la ve todo el hogar, pero no quién. Nadie. */
  entity: EntityVisibility | null;
}

/** Reglas de todos los módulos, también de los desactivados: su actividad se sigue viendo (RF-NUC-58). */
export async function loadVisibilityRules(): Promise<VisibilityRule[]> {
  // Sin configurar no se enseña todo: se falla.
  if (!current) throw new Error("La visibilidad de las entidades no está configurada (falta `configureEntityVisibility` en el arranque)");
  const { descriptors, visibility } = current;
  const loaded = await Promise.all(
    visibility.map(async ({ moduleId, provider }) => Object.entries(await provider()).map(([entityType, entity]): VisibilityRule => ({ moduleId, entityType, entity }))),
  );
  const rules = loaded.flat();
  const missing = descriptors.flatMap((descriptor) =>
    descriptor.entities
      .filter((entity) => entity.memberScoped && !rules.some((rule) => rule.moduleId === descriptor.id && rule.entityType === entity.type))
      .map((entity): VisibilityRule => ({ moduleId: descriptor.id, entityType: entity.type, entity: null })),
  );
  return [...rules, ...missing];
}

const isRuleOf = (ref: Pick<EntityRef, "moduleId" | "entityType">) => (rule: VisibilityRule) => rule.moduleId === ref.moduleId && rule.entityType === ref.entityType;

/** Las subconsultas del módulo no dependen de la tabla de fuera: valen en cualquiera. */
type AnyBuilder = Parameters<EntityVisibility["visibleIds"]>[0];

/** Tablas del núcleo cuyas filas apuntan a una entidad con `refModule`, `refType` y `refId`. */
type RefTable = "core_reminder" | "core_notification";

/**
 * Condición SQL: fuera lo que se refiere a una entidad que `memberId` no ve AHORA. Va en la consulta,
 * no sobre la página ya leída, que delataría cuántas hay. De una entidad que ya no existe, nada.
 */
export function whereRefVisible<T extends RefTable>(builder: ExpressionBuilder<TenantDatabase, T>, rules: readonly VisibilityRule[], memberId: string): Expression<SqlBool> {
  // Las dos tablas llaman igual a esas columnas: basta con tipar una.
  const eb = builder as unknown as ExpressionBuilder<TenantDatabase, "core_reminder">;
  return eb.and(
    rules.map(({ moduleId, entityType, entity }) =>
      eb.or([
        eb("refModule", "is", null),
        eb("refModule", "<>", moduleId),
        eb("refType", "<>", entityType),
        ...(entity ? [eb("refId", "in", entity.visibleIds(eb as unknown as AnyBuilder, memberId))] : []),
      ]),
    ),
  );
}

/**
 * De estos miembros, los que ven la entidad ahora: todos si la ve todo el que ve su módulo. No mira
 * permisos, módulo activo ni acceso, que se comprueban aparte.
 */
export async function membersWhoSee(db: TenantDb, ref: EntityRef | null, memberIds: readonly string[]): Promise<string[]> {
  if (ref === null || memberIds.length === 0) return [...memberIds];
  const rule = (await loadVisibilityRules()).find(isRuleOf(ref));
  if (!rule) return [...memberIds];
  const { entity } = rule;
  if (!entity) return [];
  const rows = await db
    .selectFrom("core_member")
    .select("id")
    .where((eb) => eb.or(memberIds.map((memberId) => eb.and([eb("id", "=", memberId), contains(eb, ref.entityId, entity.visibleIds(eb as unknown as AnyBuilder, memberId))]))))
    .execute();
  const seen = new Set(rows.map((row) => row.id));
  return memberIds.filter((id) => seen.has(id));
}

/** ¿La ve este miembro ahora? */
export const isSeenBy = async (db: TenantDb, ref: EntityRef | null, memberId: string): Promise<boolean> => (await membersWhoSee(db, ref, [memberId])).length > 0;

/** ¿Decide su módulo, entidad a entidad, quién la ve? */
export const isMemberScopedRef = async (ref: EntityRef | null): Promise<boolean> => ref !== null && (await loadVisibilityRules()).some(isRuleOf(ref));

/**
 * ¿La ve ahora TODO el hogar? Si no, lo que se haga con ella no se anota en la actividad (al pasarla
 * al hogar se vería lo que ponía cuando era privada) ni se nombra en un correo.
 */
export async function isOpenToHousehold(db: TenantDb, ref: EntityRef | null): Promise<boolean> {
  if (ref === null) return true;
  const rule = (await loadVisibilityRules()).find(isRuleOf(ref));
  if (!rule) return true;
  const { entity } = rule;
  if (!entity) return false;
  const row = await db
    .selectFrom("core_household")
    .select("id")
    .where((eb) => contains(eb, ref.entityId, entity.householdIds(eb as unknown as AnyBuilder)))
    .executeTakeFirst();
  return row !== undefined;
}

const contains = <T extends keyof TenantDatabase>(eb: ExpressionBuilder<TenantDatabase, T>, id: string, ids: ReturnType<EntityVisibility["visibleIds"]>): Expression<SqlBool> => eb(eb.val(id), "in", ids as never);
