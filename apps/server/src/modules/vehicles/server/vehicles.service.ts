import type { Page, PageQuery } from "@fogarr/core/contract";
import type { Vehicle } from "@fogarr/module-vehicles/domain/types";
import { instantFromDb, toPage } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { findVehicles } from "./vehicles.repo";

// Servicios del módulo: funciones públicas `(ctx, input) → resultado` que devuelven los
// tipos de salida del contrato (`domain/types.ts`), nunca filas de la base de datos. No conocen
// `Request`, cookies ni cabeceras. Toda escritura empieza por `requirePermission(ctx, …)`.
//
// TODO(vehicles): resto de servicios de docs/spec/05-vehiculos.md.

function toVehicle(row: Awaited<ReturnType<typeof findVehicles>>[number]): Vehicle {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    make: row.make,
    model: row.model,
    plate: row.plate,
    fuelType: row.fuelType,
    currentOdometerKm: row.currentOdometerKm,
    nextInspectionDate: row.nextInspectionDate,
    archivedAt: instantFromDb(row.archivedAt),
  };
}

export async function listVehicles(ctx: HouseholdContext, input: PageQuery): Promise<Page<Vehicle>> {
  const rows = await findVehicles(ctx.db, input);
  return toPage(rows, input, toVehicle);
}
