import { CALENDAR_MAX_PROVIDER_ITEMS } from "@fogarr/core/kernel";
import type { CalendarProvider } from "@/core/kernel";
import { refOf } from "./common";
import { readSettings } from "./read-settings";

type Items = Awaited<ReturnType<CalendarProvider["list"]>>;

/**
 * Lo que Vehículos aporta a la agenda (RF-VEH-38): las intervenciones y las inspecciones ya hechas. Lo
 * que vence ya sale solo: son recordatorios.
 */
export const vehiclesCalendar: CalendarProvider = {
  async list(ctx, range) {
    if (!ctx.can("vehicles.vehicle.read")) return [];
    // Uno más del máximo: el núcleo lo recorta y dice que falta algo.
    const limit = CALENDAR_MAX_PROVIDER_ITEMS + 1;
    const [records, inspections, { countryProfile }] = await Promise.all([
      ctx.db
        .selectFrom("vehicles_service_record")
        .innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_service_record.vehicleId")
        .select(["vehicles_service_record.id", "vehicles_service_record.title", "vehicles_service_record.serviceDate as date", "vehicles_service_record.amountCents", "vehicles_vehicle.name as vehicle"])
        .where("vehicles_service_record.serviceDate", ">=", range.from)
        .where("vehicles_service_record.serviceDate", "<=", range.to)
        .orderBy("vehicles_service_record.serviceDate")
        .orderBy("vehicles_service_record.id")
        .limit(limit)
        .execute(),
      ctx.db
        .selectFrom("vehicles_inspection")
        .innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_inspection.vehicleId")
        .select(["vehicles_inspection.id", "vehicles_inspection.inspectionDate as date", "vehicles_inspection.amountCents", "vehicles_vehicle.name as vehicle"])
        .where("vehicles_inspection.inspectionDate", ">=", range.from)
        .where("vehicles_inspection.inspectionDate", "<=", range.to)
        .orderBy("vehicles_inspection.inspectionDate")
        .orderBy("vehicles_inspection.id")
        .limit(limit)
        .execute(),
      readSettings(ctx.db),
    ]);
    const amount = (cents: number | null) => (cents === null ? {} : { amount: { cents, currency: ctx.household.currency } });
    const items: Items = [
      ...records.map((row) => ({
        id: `vehicles:serviceRecord:${row.id}`,
        date: row.date,
        kind: "vehicles.serviceRecord",
        titleKey: "vehicles.calendar.serviceRecord",
        titleParams: { title: row.title, vehicle: row.vehicle },
        ref: refOf("serviceRecord", row.id),
        done: true,
        ...amount(row.amountCents),
      })),
      ...inspections.map((row) => ({
        id: `vehicles:inspection:${row.id}`,
        date: row.date,
        kind: "vehicles.inspection",
        titleKey: `vehicles.calendar.inspection.${countryProfile}`,
        titleParams: { vehicle: row.vehicle },
        ref: refOf("inspection", row.id),
        done: true,
        ...amount(row.amountCents),
      })),
    ];
    return items.sort((a, b) => ((a.date ?? "") < (b.date ?? "") ? -1 : (a.date ?? "") > (b.date ?? "") ? 1 : 0));
  },
};
