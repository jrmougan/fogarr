import { countryProfile } from "@fogarr/module-vehicles/domain/country-profiles/index";
import { lastPolicy, pendingRecheck } from "@fogarr/module-vehicles/domain/obligations";
import { odometerScale } from "@fogarr/module-vehicles/domain/odometer-rules";
import { dateDueStatus } from "@fogarr/module-vehicles/domain/service-intervals";
import type { VehiclesSettings } from "@fogarr/module-vehicles/domain/settings";
import type { DueItem, DueStatus } from "@fogarr/module-vehicles/domain/types";
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { listExpiringDocuments } from "@/core/documents";
import { todayOf, type VehicleRow } from "./common";
import { toPoint } from "./odometer-store";
import { duesOfPlan, measureVehicle, planQuery, type PlanRow, type VehicleMeasure } from "./refresh";
import { PATHS } from "./resolvers";
import { readSettings } from "./read-settings";

// Qué vence en cada vehículo (RF-VEH-03, RF-VEH-14 y RF-VEH-37), con una lectura por tabla para todos
// los que se pidan. Es lo que enseñan el garaje, la ficha, el widget y MCP.

const URGENCY: Record<string, number> = { OVERDUE: 0, DUE_SOON: 1, OK: 2 };
/** Primero lo vencido, luego lo próximo; dentro, por fecha, y lo que no tiene, por kilómetros que faltan. */
export function byUrgency(a: DueItem, b: DueItem): number {
  const rank = (URGENCY[a.status] ?? 2) - (URGENCY[b.status] ?? 2);
  if (rank !== 0) return rank;
  if (a.dueDate !== b.dueDate) return a.dueDate === null ? 1 : b.dueDate === null ? -1 : a.dueDate < b.dueDate ? -1 : 1;
  return (a.remainingKm ?? 0) - (b.remainingKm ?? 0) || (a.id < b.id ? -1 : 1);
}

export interface VehicleDues {
  items: DueItem[];
  plans: PlanRow[];
  measure: VehicleMeasure;
  status: DueStatus;
  overdueCount: number;
  dueSoonCount: number;
}

/** De cada vehículo, por su id. Un archivado no vence: sus elementos van vacíos. `documentsUntil`: hasta cuándo se miran los documentos; por defecto, los próximos. */
export async function loadDues(ctx: HouseholdContext, vehicles: readonly VehicleRow[], t: Translate, known?: VehiclesSettings, documentsUntil?: PlainDate): Promise<Map<string, VehicleDues>> {
  const result = new Map<string, VehicleDues>();
  if (vehicles.length === 0) return result;
  const { db } = ctx;
  const ids = vehicles.map((vehicle) => vehicle.id);
  const today = todayOf(ctx);
  const settings = known ?? (await readSettings(db));
  const [readings, plans, inspections, policies, taxes, fines, documents] = await Promise.all([
    db.selectFrom("vehicles_odometer_reading").select(["id", "vehicleId", "readingDate", "odometerKm", "previousFinalKm"]).where("vehicleId", "in", ids).orderBy("readingDate").orderBy("id").execute(),
    planQuery(db).where("vehicleId", "in", ids).orderBy("title").orderBy("id").execute(),
    db.selectFrom("vehicles_inspection").select(["id", "vehicleId", "inspectionDate", "result", "recheckByDate", "createdAt"]).where("vehicleId", "in", ids).execute(),
    db.selectFrom("vehicles_insurance_policy").select(["id", "vehicleId", "startDate", "endDate"]).where("vehicleId", "in", ids).execute(),
    db.selectFrom("vehicles_tax_payment").select(["id", "vehicleId", "year", "dueDate"]).where("vehicleId", "in", ids).where("paidOn", "is", null).where("dueDate", "is not", null).execute(),
    db.selectFrom("vehicles_fine").select(["id", "vehicleId", "reducedUntilDate"]).where("vehicleId", "in", ids).where("status", "=", "PENDING").where("reducedUntilDate", ">=", today).execute(),
    listExpiringDocuments(ctx, { moduleId: "vehicles", before: documentsUntil ? addToPlainDate(documentsUntil, { days: 1 }) : addToPlainDate(today, { days: settings.dueSoonDays + 1 }) }),
  ]);
  const group = <T extends { vehicleId: string }>(rows: readonly T[]) => {
    const map = new Map<string, T[]>(ids.map((id) => [id, []]));
    for (const row of rows) map.get(row.vehicleId)?.push(row);
    return (id: string) => map.get(id) ?? [];
  };
  const [readingsOf, plansOf, inspectionsOf, policiesOf, taxesOf, finesOf] = [group(readings), group(plans), group(inspections), group(policies), group(taxes), group(fines)];
  const profile = countryProfile(settings.countryProfile).key;

  for (const vehicle of vehicles) {
    const measure = measureVehicle(vehicle, readingsOf(vehicle.id).map(toPoint), settings, today);
    const items: DueItem[] = [];
    const add = (item: Pick<DueItem, "id" | "kind" | "title" | "path"> & Partial<DueItem>, status: DueStatus) =>
      items.push({ vehicleId: vehicle.id, vehicleName: vehicle.name, status, dueDate: null, isEstimated: false, dueOdometerKm: null, remainingKm: null, ...item });
    if (vehicle.archivedAt === null) {
      if (vehicle.hasInspection && !vehicle.isInspectionExempt) {
        const recheck = pendingRecheck(inspectionsOf(vehicle.id));
        if (recheck) {
          const dueDate = recheck.recheckByDate;
          add({ id: `inspectionRecheck:${recheck.id}`, kind: "INSPECTION_RECHECK", title: t(`vehicles.profile.${profile}.recheckName`), dueDate, path: PATHS.inspection(vehicle.id, recheck.id) }, dueDate === null ? "DUE_SOON" : dateDueStatus(dueDate, today, settings.dueSoonDays));
        }
        if (vehicle.nextInspectionDate !== null) {
          add(
            { id: `inspection:${vehicle.id}`, kind: "INSPECTION", title: t(`vehicles.profile.${profile}.inspectionName`), dueDate: vehicle.nextInspectionDate, path: `/vehicles/${vehicle.id}/inspections` },
            dateDueStatus(vehicle.nextInspectionDate, today, settings.dueSoonDays),
          );
        }
      }
      const policy = vehicle.hasInsurance ? lastPolicy(policiesOf(vehicle.id)) : null;
      if (policy) add({ id: `insurance:${policy.id}`, kind: "INSURANCE", title: t("vehicles.entity.insurancePolicy"), dueDate: policy.endDate, path: PATHS.insurancePolicy(vehicle.id, policy.id) }, dateDueStatus(policy.endDate, today, settings.dueSoonDays));
      if (vehicle.hasTax && !vehicle.isTaxExempt) {
        for (const tax of taxesOf(vehicle.id)) {
          if (tax.dueDate !== null) add({ id: `tax:${tax.id}`, kind: "TAX", title: t(`vehicles.due.taxOf.${profile}`, { year: String(tax.year) }), dueDate: tax.dueDate, path: PATHS.taxPayment(vehicle.id, tax.id) }, dateDueStatus(tax.dueDate, today, settings.dueSoonDays));
        }
      }
      // Pasado el pronto pago ya no hay nada que vigilar: la multa sigue pendiente en su lista.
      for (const fine of finesOf(vehicle.id)) {
        if (fine.reducedUntilDate !== null) add({ id: `fine:${fine.id}`, kind: "FINE", title: t("vehicles.due.fine"), dueDate: fine.reducedUntilDate, path: PATHS.fine(vehicle.id, fine.id) }, dateDueStatus(fine.reducedUntilDate, today, settings.dueSoonDays));
      }
      for (const plan of plansOf(vehicle.id)) {
        if (!plan.isActive) continue;
        const due = duesOfPlan(plan, measure);
        add(
          {
            id: `service:${plan.id}`,
            kind: "SERVICE",
            title: plan.title,
            dueDate: due.effectiveDueDate,
            isEstimated: due.effectiveDueDate !== null && due.effectiveDueDate !== due.nextDueDate,
            dueOdometerKm: due.nextDueTotalKm === null ? null : odometerScale(measure.points).toCurrentShown(due.nextDueTotalKm),
            remainingKm: due.remainingKm,
            path: PATHS.servicePlan(vehicle.id, plan.id),
          },
          due.status,
        );
      }
      for (const document of documents) {
        if (document.subject?.entityId !== vehicle.id || !document.expiresOn) continue;
        add({ id: `document:${document.id}`, kind: "DOCUMENT", title: document.title, dueDate: document.expiresOn, path: `/documents?open=${document.id}` }, dateDueStatus(document.expiresOn, today, settings.dueSoonDays));
      }
    }
    items.sort(byUrgency);
    const overdueCount = items.filter((item) => item.status === "OVERDUE").length;
    const dueSoonCount = items.filter((item) => item.status === "DUE_SOON").length;
    result.set(vehicle.id, { items, plans: plansOf(vehicle.id), measure, status: overdueCount > 0 ? "OVERDUE" : dueSoonCount > 0 ? "DUE_SOON" : "OK", overdueCount, dueSoonCount });
  }
  return result;
}
