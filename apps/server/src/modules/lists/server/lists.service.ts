import type { Page, PageQuery } from "@fogarr/core/contract";
import type { ListSummary } from "@fogarr/module-lists/domain/types";
import { listProgress } from "@fogarr/module-lists/domain/progress";
import { instantFromDb, toPage } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { findLists } from "./lists.repo";

// Servicios del módulo: funciones públicas `(ctx, input) → resultado` que devuelven los
// tipos de salida del contrato (`domain/types.ts`), nunca filas de la base de datos. No conocen
// `Request`, cookies ni cabeceras. Toda escritura empieza por `requirePermission(ctx, …)`.
//
// TODO(lists): resto de servicios de docs/spec/03-listas.md.

function toListSummary(row: Awaited<ReturnType<typeof findLists>>[number]): ListSummary {
  const progress = listProgress(row.items);
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    icon: row.icon,
    color: row.color,
    visibility: row.visibility,
    sortOrder: row.sortOrder,
    archivedAt: instantFromDb(row.archivedAt),
    itemCount: progress.itemCount,
    checkedCount: progress.checkedCount,
  };
}

export async function listLists(ctx: HouseholdContext, input: PageQuery): Promise<Page<ListSummary>> {
  const rows = await findLists(ctx.db, input);
  return toPage(rows, input, toListSummary);
}
