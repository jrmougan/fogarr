import type { ExpressionBuilder } from "kysely";
import type { ModuleId } from "@fogarr/core/kernel";
import type { TenantDatabase } from "@/core/db";
import type { EntityVisibility, VisibilityProvider } from "@/core/kernel";

// Qué entradas de la actividad ve un miembro cuando un módulo tiene entidades que no ve todo el
// hogar (una lista privada). El núcleo no sabe de quién es cada entidad: se lo pregunta al módulo
// (`providers.visibility`). Es el ÚNICO mecanismo: todo lo que enseñe `core_activity` a alguien
// pasa por `whereActivityVisible`.

export interface ActivityConfig {
  /** Los `providers.visibility` del registro, por módulo. */
  visibility: ReadonlyArray<{ moduleId: ModuleId; provider: () => Promise<VisibilityProvider> }>;
}

let current: ActivityConfig | null = null;

/** La llama `src/bootstrap.ts` una vez. El núcleo no importa módulos. */
export function configureActivity(config: ActivityConfig): void {
  current = config;
}

export interface ActivityVisibilityRule extends EntityVisibility {
  moduleId: ModuleId;
  entityType: string;
}

/** Reglas de todos los módulos, también de los desactivados: su actividad se sigue viendo (RF-NUC-58). */
export async function loadActivityVisibility(): Promise<ActivityVisibilityRule[]> {
  // Sin configurar no se enseña todo: se falla.
  if (!current) throw new Error("La actividad no está configurada (falta `configureActivity` en el arranque)");
  const loaded = await Promise.all(
    current.visibility.map(async ({ moduleId, provider }) =>
      Object.entries(await provider()).map(([entityType, rule]) => ({ ...rule, moduleId, entityType })),
    ),
  );
  return loaded.flat();
}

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
  rules: readonly ActivityVisibilityRule[],
  memberId: string,
) {
  return eb.and(
    rules.map(({ moduleId, entityType, visibleIds, deletedEvent }) =>
      eb.or([
        eb("core_activity.refModule", "is", null),
        eb("core_activity.refModule", "<>", moduleId),
        eb("core_activity.refType", "<>", entityType),
        eb("core_activity.refId", "in", visibleIds(eb, memberId)),
        ...(deletedEvent === undefined
          ? []
          : [
              eb.exists(
                eb
                  .selectFrom("core_activity as deletion")
                  .select("deletion.id")
                  .where("deletion.refModule", "=", moduleId)
                  .where("deletion.refType", "=", entityType)
                  .whereRef("deletion.refId", "=", "core_activity.refId")
                  .where("deletion.event", "=", deletedEvent),
              ),
            ]),
      ]),
    ),
  );
}
