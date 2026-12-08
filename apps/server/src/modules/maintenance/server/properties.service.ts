import type { Page, PageQuery } from "@fogarr/core/contract";
import type { Property } from "@fogarr/module-maintenance/domain/types";
import { instantFromDb, toPage } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { findProperties } from "./properties.repo";

// Servicios del módulo: funciones públicas `(ctx, input) → resultado` que devuelven los
// tipos de salida del contrato (`domain/types.ts`), nunca filas de la base de datos. No conocen
// `Request`, cookies ni cabeceras. Toda escritura empieza por `requirePermission(ctx, …)`.
//
// TODO(maintenance): resto de servicios de docs/spec/06-mantenimiento.md.

function toProperty(row: Awaited<ReturnType<typeof findProperties>>[number]): Property {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    tenure: row.tenure,
    isDefault: row.isDefault,
    city: row.city,
    sortOrder: row.sortOrder,
    archivedAt: instantFromDb(row.archivedAt),
  };
}

export async function listProperties(ctx: HouseholdContext, input: PageQuery): Promise<Page<Property>> {
  const rows = await findProperties(ctx.db, input);
  return toPage(rows, input, toProperty);
}
