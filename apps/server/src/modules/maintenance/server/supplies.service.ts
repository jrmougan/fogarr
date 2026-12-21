import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import { normalizeText } from "@fogarr/core/lib/text";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { lockListTargets, propose } from "@/core/list-proposals";
import { requirePermission } from "@/core/permissions";
import { listsUnavailable } from "./errors";
import { loadTask, taskRef } from "./task-records";

// «Añadir a la lista» los consumibles de una tarea (RF-MAN-59), con las propuestas del núcleo. Los
// textos llegan ya confirmados: aquí se proponen y se aceptan en la misma transacción, uno a uno.

type In = InferContractRouterInputs<typeof maintenanceContract>;
type Out = InferContractRouterOutputs<typeof maintenanceContract>;

const MAX_ATTEMPTS = 4;

const isDeadlock = (error: unknown): boolean => error instanceof Error && "code" in error && error.code === "40P01";

/**
 * Red de seguridad: repite la transacción si PostgreSQL la elige para romper un interbloqueo. Con las
 * listas bloqueadas de antemano (`lockListTargets`) no debería ocurrir.
 */
async function retryingDeadlocks<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !isDeadlock(error)) throw error;
    }
  }
}

/** O entran todos o ninguno: sin permiso en una de las listas, el 403 de Listas lo deshace entero. */
export async function addSuppliesToList(ctx: HouseholdContext, input: In["tasks"]["addSuppliesToList"], _t: Translate): Promise<Out["tasks"]["addSuppliesToList"]> {
  requirePermission(ctx, "maintenance.task.complete");
  const addAll = () => ctx.db.transaction(async (tx) => {
    const task = await loadTask(tx, input.taskId);
    // Dos envíos a la vez en el hogar, uno detrás de otro: si no, se esperarían entre sí en cuanto
    // repartieran entre las mismas listas (o los mismos consumibles) en distinto orden.
    await tx.lockKey("maintenance.supplies");
    if (!(await lockListTargets(ctx, input.items.map((item) => item.listId), { tx }))) throw listsUnavailable();
    const items: Out["tasks"]["addSuppliesToList"]["items"] = [];
    for (const { text, quantity, listId } of input.items) {
      const result = await propose(
        { ...ctx, db: tx },
        { source: taskRef(task.id), text, quantity, dedupeKey: `maintenance:task:${task.id}:supply:${normalizeText(text)}` },
        { tx, accept: { listId } },
      );
      if (!result.available) throw listsUnavailable();
      items.push({ text, href: result.accepted?.href ?? null });
    }
    return { items };
  });
  return retryingDeadlocks(addAll);
}
