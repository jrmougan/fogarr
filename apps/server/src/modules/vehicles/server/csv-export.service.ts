import { CSV_BOM, csvLine, decimalToCsv, type CsvCell } from "@fogarr/module-vehicles/domain/csv";
import { energyUnit } from "@fogarr/module-vehicles/domain/energy";
import { EXPORT_CSV_MIME } from "@fogarr/module-vehicles/domain/types";
import { contentDisposition } from "@/core/attachments";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { readVehicle, todayOf } from "./common";
import type { In, Out } from "./contract-types";
import { loadCostEntries } from "./cost-entries";

const header = (t: Translate, columns: readonly string[]): CsvCell[] => columns.map((column) => t(`vehicles.csv.${column}`));

async function refuelLines(ctx: HouseholdContext, vehicleId: string, t: Translate): Promise<CsvCell[][]> {
  const rows = await ctx.db.selectFrom("vehicles_refuel").selectAll().where("vehicleId", "=", vehicleId).orderBy("refuelDate", "desc").orderBy("createdAt", "desc").orderBy("id", "desc").execute();
  const yesNo = (value: boolean) => t(value ? "vehicles.csv.yes" : "vehicles.csv.no");
  return [
    header(t, ["date", "energy", "quantity", "unit", "unitPrice", "amount", "currency", "odometerKm", "fullTank", "missedPrevious", "chargeKind", "station", "notes"]),
    ...rows.map((row): CsvCell[] => [
      row.refuelDate,
      t(`vehicles.energy.${row.energyKind}`),
      decimalToCsv(row.quantityMilli, 3),
      energyUnit(row.energyKind),
      decimalToCsv(row.unitPriceMillis, 3),
      decimalToCsv(row.amountCents, 2),
      ctx.household.currency,
      decimalToCsv(row.odometerKm, 0),
      yesNo(row.isFullTank),
      yesNo(row.missedPrevious),
      row.chargeKind === null ? null : t(`vehicles.charge.${row.chargeKind}`),
      row.station,
      row.notes,
    ]),
  ];
}

async function costLines(ctx: HouseholdContext, vehicleId: string, t: Translate): Promise<CsvCell[][]> {
  const entries = await loadCostEntries(ctx, vehicleId, { from: null, to: null }, t);
  return [
    header(t, ["date", "category", "title", "amount", "currency"]),
    ...entries.map((entry): CsvCell[] => [entry.date, t(`vehicles.costCategory.${entry.category}`), entry.title, decimalToCsv(entry.amountCents, 2), ctx.household.currency]),
  ];
}

/** Todos los repostajes o todos los costes de un vehículo, en CSV (RF-VEH-43). Es una lectura: vale también con el hogar o el vehículo archivados. */
export async function exportVehicle(ctx: HouseholdContext, input: In["exports"]["download"], t: Translate): Promise<Out["exports"]["download"]> {
  requirePermission(ctx, "vehicles.data.export", { evenArchived: true });
  const { id } = await readVehicle(ctx, input.vehicleId);
  const lines = await (input.kind === "refuels" ? refuelLines : costLines)(ctx, id, t);
  // Nombre fijo más la fecha de hoy: nada que venga de un usuario.
  const fileName = `fogarr-${input.kind === "refuels" ? "repostajes" : "costes-vehiculo"}-${todayOf(ctx)}.csv`;
  return {
    headers: { "content-disposition": contentDisposition("attachment", fileName), "cache-control": "no-store", "x-content-type-options": "nosniff" },
    body: new File([CSV_BOM, ...lines.map(csvLine)], fileName, { type: EXPORT_CSV_MIME }),
  };
}
