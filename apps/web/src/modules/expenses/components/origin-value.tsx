import { useHousehold } from "@fogarr/core/client";
import type { ExpenseAllocation, ExpenseOrigin } from "@fogarr/module-expenses/domain/types";
import { InternalLink } from "@/core/components";

/** El título de la entidad o, si quien mira no puede verla, el nombre de su módulo. */
export function useOriginTitle(householdId: string, origin: ExpenseOrigin | ExpenseAllocation | null | undefined): string {
  const info = useHousehold(householdId);
  return origin ? (origin.title ?? info.data?.modules.find((module) => module.id === origin.moduleId)?.name ?? origin.moduleId) : "";
}

/**
 * De dónde viene un gasto (RF-GAS-57) o a qué está imputado (RF-NUC-174). El título y la ruta los resuelve el servidor solo si quien mira puede ver la entidad; si no, el nombre del módulo.
 */
export function OriginValue({ householdId, origin }: { householdId: string; origin: ExpenseOrigin | ExpenseAllocation }) {
  const title = useOriginTitle(householdId, origin);
  return (
    <>
      {origin.href ? (
        <InternalLink href={origin.href} className="text-primary hover:underline">
          {title}
        </InternalLink>
      ) : (
        title
      )}
      {origin.subtitle ? <span className="text-muted"> · {origin.subtitle}</span> : null}
    </>
  );
}
