import type { ExpressionBuilder } from "kysely";
import type { TenantDatabase } from "@/core/db";
import type { VisibilityRule } from "@/core/entity-visibility";

// Qué entradas de la actividad ve un miembro cuando un módulo tiene entidades que no ve todo el
// hogar (una lista privada). Quién ve cada una lo dice `@/core/entity-visibility`; aquí, además, qué
// pasa con lo anotado de una que ya no existe. Todo lo que enseñe `core_activity` a alguien
// pasa por `whereActivityVisible`.

/**
 * Condición SQL sobre `core_activity`: deja fuera lo que se refiere a una entidad que `memberId`
 * no ve AHORA, aunque se anotara cuando la veía todo el hogar. Va en la consulta, no sobre la
 * página ya leída: así la paginación por cursor no devuelve páginas cortas ni delata cuántas hay.
 *
 * Falla en cerrado: de una entidad que ya no existe solo se enseña la historia si se borró a la
 * vista de todos (`deletedEvent`). Si no, borrar una lista privada volvería a enseñar su nombre.
 */
export function whereActivityVisible(
  eb: ExpressionBuilder<TenantDatabase, "core_activity">,
  rules: readonly VisibilityRule[],
  memberId: string,
) {
  return eb.and(
    rules.map(({ moduleId, entityType, entity }) =>
      eb.or([
        eb("core_activity.refModule", "is", null),
        eb("core_activity.refModule", "<>", moduleId),
        eb("core_activity.refType", "<>", entityType),
        ...(entity ? [eb("core_activity.refId", "in", entity.visibleIds(eb, memberId))] : []),
        ...(entity?.deletedEvent === undefined
          ? []
          : [
              eb.exists(
                eb
                  .selectFrom("core_activity as deletion")
                  .select("deletion.id")
                  .where("deletion.refModule", "=", moduleId)
                  .where("deletion.refType", "=", entityType)
                  .whereRef("deletion.refId", "=", "core_activity.refId")
                  .where("deletion.event", "=", entity.deletedEvent),
              ),
            ]),
      ]),
    ),
  );
}
