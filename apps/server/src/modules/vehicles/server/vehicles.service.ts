import { countryProfile } from "@fogarr/module-vehicles/domain/country-profiles/index";
import { latestFavorable } from "@fogarr/module-vehicles/domain/obligations";
import { normalizePlate } from "@fogarr/module-vehicles/domain/plate";
import type { VehiclesSettings } from "@fogarr/module-vehicles/domain/settings";
import { quickFactsSchema, type CreateVehicleInput, type UpdateVehicleInput, type Vehicle, type VehicleDetail, type VehicleDriver, type VehicleWarning } from "@fogarr/module-vehicles/domain/types";
import { typeDefaults } from "@fogarr/module-vehicles/domain/vehicle-type-defaults";
import { isSuspiciousVin, normalizeVin } from "@fogarr/module-vehicles/domain/vin";
import type { PageQuery } from "@fogarr/core/contract";
import { entityRefKey } from "@fogarr/core/kernel";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { listForMany } from "@/core/attachments";
import { instantFromDb, jsonb, toPage, type TenantDb } from "@/core/db";
import { countExpenseDocuments, listCostsBySubject, lockCostSource, removeAllocationsFor, removeCost } from "@/core/costs";
import { archiveDocumentsFor, removeDocumentsFor, restoreDocumentsFor } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { releaseAttachments, setAttachments } from "./attachment-links";
import { inBatches } from "./batches";
import { lockVehicle, readVehicle, refOf, sourceOf, todayOf, vehicleQuery, writableVehicle, type VehicleRow, type VehiclesEntity } from "./common";
import { averagesSince, loadEnergyLogs } from "./consumption";
import type { In, Out } from "./contract-types";
import { loadDrivers, setDrivers } from "./drivers";
import { loadDues, type VehicleDues } from "./dues";
import { confirmNameMismatch, invalid, isUniqueViolation, plateTaken, sectionDisabled } from "./errors";
import { loadPendingRecheck } from "./inspections.service";
import { loadCurrentPolicies } from "./insurance.service";
import { loadOpenIssues, openIssueRows } from "./issues.service";
import { pastDay } from "./log-input";
import { insertReading } from "./odometer.service";
import { setDerivedReading } from "./odometer-store";
import { reviveInspection } from "./record-support";
import { refreshVehicle } from "./refresh";
import { readSettings } from "./read-settings";
import { insertPlan } from "./service-plans.service";

// Ficha, garaje y conductores (RF-VEH-01 a RF-VEH-05, RF-VEH-15, RF-VEH-20, RF-VEH-32 y RF-VEH-33).

// ---------------------------------------------------------------------------------------
// Lecturas

interface Loaded {
  drivers: Map<string, VehicleDriver[]>;
  dues: Map<string, VehicleDues>;
  openIssues: Map<string, number>;
  photo(vehicleId: string): string | null;
}

/** Lo que acompaña a cada vehículo, con una lectura por tabla sean los que sean (RNF-VEH-02). */
async function load(ctx: HouseholdContext, rows: readonly VehicleRow[], t: Translate, settings?: VehiclesSettings): Promise<Loaded> {
  const ids = rows.map((row) => row.id);
  const active = rows.filter((row) => row.archivedAt === null).map((row) => row.id);
  const [drivers, dues, photos, issues] = await Promise.all([
    loadDrivers(ctx.db, ids),
    loadDues(ctx, rows, t, settings),
    listForMany(ctx, ids.map((id) => refOf("vehicle", id)), "avatar"),
    openIssueRows(ctx.db, active),
  ]);
  const openIssues = new Map<string, number>();
  for (const { vehicleId } of issues) openIssues.set(vehicleId, (openIssues.get(vehicleId) ?? 0) + 1);
  return { drivers, dues, openIssues, photo: (id) => photos.get(entityRefKey(refOf("vehicle", id)))?.[0]?.id ?? null };
}

function toVehicle(ctx: HouseholdContext, row: VehicleRow, loaded: Loaded): Vehicle {
  const drivers = loaded.drivers.get(row.id) ?? [];
  const dues = loaded.dues.get(row.id);
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    make: row.make,
    model: row.model,
    plate: row.plate,
    fuelType: row.fuelType,
    currentOdometerKm: row.currentOdometerKm,
    currentOdometerDate: row.currentOdometerDate,
    nextInspectionDate: row.nextInspectionDate,
    archivedAt: instantFromDb(row.archivedAt),
    photoAttachmentId: loaded.photo(row.id),
    tracksOdometer: row.tracksOdometer,
    tracksEnergy: row.tracksEnergy,
    hasInspection: row.hasInspection,
    hasInsurance: row.hasInsurance,
    hasTax: row.hasTax,
    homeElectricityPriceMillis: row.homeElectricityPriceMillis,
    drivers,
    isMine: drivers.some((driver) => driver.memberId === ctx.member.id),
    status: dues?.status ?? "OK",
    overdueCount: dues?.overdueCount ?? 0,
    dueSoonCount: dues?.dueSoonCount ?? 0,
    openIssueCount: loaded.openIssues.get(row.id) ?? 0,
    nextDue: dues?.items[0] ?? null,
  };
}

/**
 * El garaje (RF-VEH-03): primero lo que tiene algo vencido, luego los de quien mira (RF-VEH-33) y por
 * nombre. El orden sale de los vencimientos, que se calculan: se ordena en memoria y se corta la página
 * después. Un cursor que ya no está no trae nada más.
 */
export async function listVehicles(ctx: HouseholdContext, input: PageQuery & { householdId?: string; archived?: boolean | undefined; mine?: boolean | undefined }, t: Translate): Promise<Out["vehicles"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  let query = vehicleQuery(ctx.db).where("archivedAt", input.archived ? "is not" : "is", null);
  if (input.mine) query = query.where("id", "in", (eb) => eb.selectFrom("vehicles_driver").select("vehicleId").where("memberId", "=", ctx.member.id));
  const rows = await query.execute();
  const loaded = await load(ctx, rows, t);
  const { compare } = new Intl.Collator(ctx.household.locale, { sensitivity: "base", numeric: true });
  const vehicles = rows
    .map((row) => toVehicle(ctx, row, loaded))
    .sort((a, b) => Number(b.overdueCount > 0) - Number(a.overdueCount > 0) || Number(b.isMine) - Number(a.isMine) || compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
  const start = input.cursor === undefined ? 0 : vehicles.findIndex((vehicle) => vehicle.id === input.cursor) + 1;
  return toPage(input.cursor !== undefined && start === 0 ? [] : vehicles.slice(start), input, (vehicle) => vehicle);
}

/** Orientativa y sin guardar: solo mientras no haya una fecha confirmada (RF-VEH-20 a). */
async function suggestedInspection(ctx: HouseholdContext, row: VehicleRow, settings: VehiclesSettings): Promise<string | null> {
  if (row.archivedAt !== null || !row.hasInspection || row.isInspectionExempt || row.nextInspectionDate !== null) return null;
  const inspections = await ctx.db.selectFrom("vehicles_inspection").select(["id", "inspectionDate", "result", "createdAt"]).where("vehicleId", "=", row.id).execute();
  return countryProfile(settings.countryProfile).suggestInspection({
    type: row.type,
    firstRegistrationDate: row.firstRegistrationDate,
    lastInspectionDate: latestFavorable(inspections)?.inspectionDate ?? null,
    today: todayOf(ctx),
  });
}

export async function getVehicle(ctx: HouseholdContext, input: { householdId?: string; vehicleId: string }, t: Translate): Promise<VehicleDetail> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const row = await readVehicle(ctx, input.vehicleId);
  const settings = await readSettings(ctx.db);
  const inspected = row.hasInspection && !row.isInspectionExempt;
  const [loaded, currentPolicies, pendingRecheck, suggestedInspectionDate, logs, openIssues] = await Promise.all([
    load(ctx, [row], t, settings),
    row.hasInsurance ? loadCurrentPolicies(ctx, row.id) : [],
    inspected ? loadPendingRecheck(ctx, row.id) : null,
    suggestedInspection(ctx, row, settings),
    row.tracksEnergy ? loadEnergyLogs(ctx.db, row.id) : [],
    loadOpenIssues(ctx, row),
  ]);
  const dues = loaded.dues.get(row.id);
  const usage = dues?.measure.usage ?? null;
  return {
    ...toVehicle(ctx, row, loaded),
    trim: row.trim,
    modelYear: row.modelYear,
    vin: row.vin,
    firstRegistrationDate: row.firstRegistrationDate,
    registrationCountry: row.registrationCountry,
    environmentalLabel: row.environmentalLabel,
    color: row.color,
    displacementCc: row.displacementCc,
    powerKw: row.powerKw,
    fiscalHorsepower: row.fiscalHorsepower === null ? null : Number(row.fiscalHorsepower),
    tankCapacityMl: row.tankCapacityMl,
    batteryCapacityWh: row.batteryCapacityWh,
    quickFacts: row.quickFacts === null ? null : quickFactsSchema.catch({}).parse(row.quickFacts),
    estimatedAnnualKm: row.estimatedAnnualKm,
    nextInspectionSource: row.nextInspectionSource,
    isInspectionExempt: row.isInspectionExempt,
    isTaxExempt: row.isTaxExempt,
    ownershipKind: row.ownershipKind,
    purchaseDate: row.purchaseDate,
    purchasePriceCents: row.purchasePriceCents,
    purchaseOdometerKm: row.purchaseOdometerKm,
    estimatedValueCents: row.estimatedValueCents,
    estimatedValueDate: row.estimatedValueDate,
    archiveReason: row.archiveReason,
    disposalDate: row.disposalDate,
    salePriceCents: row.salePriceCents,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    usage: usage === null ? null : { annualKm: Math.round((usage.km * 365) / usage.days), source: usage.source },
    upcoming: dues?.items ?? [],
    currentPolicies,
    suggestedInspectionDate,
    pendingRecheck,
    averageConsumption: averagesSince(logs, addToPlainDate(todayOf(ctx), { years: -1, days: 1 })),
    openIssues,
    canRemove: ctx.can("vehicles.vehicle.delete"),
    ...(ctx.can("vehicles.vehicle.delete") ? { expenseDocumentCount: await countExpenseDocuments(ctx.db, "vehicles", { subject: refOf("vehicle", row.id) }) } : {}),
  };
}

// ---------------------------------------------------------------------------------------
// Escrituras

/** Se guardan como llegan; lo demás (matrícula, bastidor, próxima ITV, datos útiles) tiene su regla. */
const PLAIN_FIELDS = [
  "name", "type", "fuelType", "make", "model", "trim", "modelYear", "firstRegistrationDate", "registrationCountry", "environmentalLabel", "color", "displacementCc", "powerKw", "fiscalHorsepower",
  "tankCapacityMl", "batteryCapacityWh", "homeElectricityPriceMillis", "estimatedAnnualKm", "isInspectionExempt", "isTaxExempt", "ownershipKind", "purchaseDate", "purchasePriceCents",
  "purchaseOdometerKm", "estimatedValueCents", "estimatedValueDate", "notes", "tracksOdometer", "tracksEnergy", "hasInspection", "hasInsurance", "hasTax",
] as const;
type PlainFields = Pick<UpdateVehicleInput, (typeof PLAIN_FIELDS)[number]>;
const plainFields = (input: UpdateVehicleInput): PlainFields => Object.fromEntries(PLAIN_FIELDS.filter((key) => input[key] !== undefined).map((key) => [key, input[key]])) as PlainFields;

const PLATE_MAX = 16;
/** Matrícula y bastidor normalizados, con sus avisos si son distintos de los que había. */
async function identity(tx: TenantDb, input: UpdateVehicleInput, current?: Pick<VehicleRow, "plate" | "vin">) {
  const fields: { plate?: string | null; vin?: string | null } = {};
  const warnings: VehicleWarning[] = [];
  if (input.plate !== undefined) {
    const plate = normalizePlate(input.plate);
    if (plate !== null && plate.length > PLATE_MAX) throw invalid("plate", "La matrícula es demasiado larga");
    fields.plate = plate;
    if (plate !== null && plate !== current?.plate && !countryProfile((await readSettings(tx)).countryProfile).isUsualPlate(plate)) warnings.push("PLATE_FORMAT_UNUSUAL");
  }
  if (input.vin !== undefined) {
    const vin = normalizeVin(input.vin);
    fields.vin = vin;
    if (vin !== current?.vin && isSuspiciousVin(vin)) warnings.push("VIN_SUSPICIOUS");
  }
  return { fields, warnings };
}

/** La lectura del día de la compra. Con el cuentakilómetros desactivado se queda como estaba hasta que se active. */
async function syncPurchase(ctx: HouseholdContext, tx: TenantDb, vehicle: Pick<VehicleRow, "id" | "tracksOdometer" | "purchaseDate" | "purchaseOdometerKm">): Promise<VehicleWarning[]> {
  if (!vehicle.tracksOdometer) return [];
  const km = vehicle.purchaseDate === null ? null : vehicle.purchaseOdometerKm;
  const date = km === null || vehicle.purchaseDate === null ? todayOf(ctx) : pastDay(ctx, vehicle.purchaseDate, "purchaseDate");
  return setDerivedReading(sourceOf(ctx, tx), vehicle.id, { sourceType: "purchase", sourceId: vehicle.id, source: "PURCHASE", date, km });
}

async function withUniquePlate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isUniqueViolation(error, "vehicles_vehicle_householdId_plate_key")) throw plateTaken();
    throw error;
  }
}

const unique = (warnings: readonly VehicleWarning[]) => [...new Set(warnings)];

type VehicleChanges = Record<string, { from: unknown; to: unknown }>;
const announce = (ctx: HouseholdContext, tx: TenantDb, event: "created" | "updated" | "restored", vehicle: { id: string; name: string }, changes?: VehicleChanges) =>
  emit(ctx, `vehicles.vehicle.${event}`, { vehicleId: vehicle.id }, { tx, ref: refOf("vehicle", vehicle.id), summaryParams: { name: vehicle.name }, ...(changes && Object.keys(changes).length > 0 ? { changes } : {}) });

/** Alta (RF-VEH-01): con tipo y nombre vale; las secciones y el combustible salen del tipo salvo que se envíen. */
export async function createVehicle(ctx: HouseholdContext, input: In["vehicles"]["create"], t: Translate): Promise<Out["vehicles"]["create"]> {
  requirePermission(ctx, "vehicles.vehicle.create");
  if (input.plans?.length) requirePermission(ctx, "vehicles.record.create");
  const id = createId();
  const warnings = await withUniquePlate(() => ctx.db.transaction((tx) => insertVehicle(ctx, tx, id, input)));
  return { ...(await getVehicle(ctx, { vehicleId: id }, t)), warnings };
}

async function insertVehicle(ctx: HouseholdContext, tx: TenantDb, id: string, input: CreateVehicleInput): Promise<VehicleWarning[]> {
  const { hasPlate: _hasPlate, ...defaults } = typeDefaults(input.type);
  const { fields, warnings } = await identity(tx, input);
  const nextInspectionDate = input.nextInspectionDate ?? null;
  const row = await tx
    .insertInto("vehicles_vehicle")
    .values({
      ...defaults,
      ...plainFields(input),
      type: input.type,
      name: input.name,
      ...fields,
      quickFacts: input.quickFacts ? jsonb(input.quickFacts) : null,
      nextInspectionDate,
      nextInspectionSource: nextInspectionDate === null ? null : "MANUAL",
      id,
      createdByMemberId: ctx.member.id,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  if (input.photoAttachmentId) await setAttachments(ctx, tx, refOf("vehicle", id), { avatar: [input.photoAttachmentId] });
  if (input.drivers) await setDrivers(tx, id, input.drivers, ctx.now);
  await announce(ctx, tx, "created", row);
  warnings.push(...(await syncPurchase(ctx, tx, row)));
  const source = sourceOf(ctx, tx);
  if (input.currentOdometerKm !== undefined) {
    if (!row.tracksOdometer) throw sectionDisabled();
    warnings.push(...(await insertReading(source, id, { readingDate: todayOf(ctx), odometerKm: input.currentOdometerKm })));
  }
  // Después de las lecturas: un plan por kilómetros parte de ellas.
  for (const plan of input.plans ?? []) await insertPlan(ctx, tx, row, plan);
  await refreshVehicle(source, id);
  return unique(warnings);
}

/** Lo que cuenta la actividad de una edición: ni la matrícula, ni el bastidor, ni importes (RNF-VEH-11). */
const SHOWN_CHANGES = ["name", "type", "fuelType", "nextInspectionDate"] as const;

/** Cambia lo enviado de la ficha. Confirmar otra próxima ITV la deja como puesta a mano; `null` la quita. */
export async function updateVehicle(ctx: HouseholdContext, input: In["vehicles"]["update"], t: Translate): Promise<Out["vehicles"]["update"]> {
  requirePermission(ctx, "vehicles.vehicle.update");
  const warnings = await withUniquePlate(() =>
    ctx.db.transaction(async (tx) => {
      const row = await writableVehicle(tx, input.vehicleId);
      const { fields, warnings } = await identity(tx, input, row);
      const moved = input.nextInspectionDate !== undefined && input.nextInspectionDate !== row.nextInspectionDate;
      const next = await tx
        .updateTable("vehicles_vehicle")
        .set({
          ...plainFields(input),
          ...fields,
          ...(input.quickFacts === undefined ? {} : { quickFacts: input.quickFacts === null ? null : jsonb(input.quickFacts) }),
          ...(moved ? { nextInspectionDate: input.nextInspectionDate, nextInspectionSource: input.nextInspectionDate === null ? null : ("MANUAL" as const) } : {}),
          updatedAt: ctx.now,
        })
        .where("id", "=", row.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      const photo = input.photoAttachmentId !== undefined && (await setAttachments(ctx, tx, refOf("vehicle", row.id), { avatar: input.photoAttachmentId === null ? [] : [input.photoAttachmentId] }));
      if (!photo && JSON.stringify({ ...next, updatedAt: null }) === JSON.stringify({ ...row, updatedAt: null })) return unique(warnings);
      const changes = Object.fromEntries(SHOWN_CHANGES.filter((key) => next[key] !== row[key]).map((key) => [key, { from: row[key], to: next[key] }]));
      await announce(ctx, tx, "updated", next, changes);
      warnings.push(...(await syncPurchase(ctx, tx, next)));
      const source = sourceOf(ctx, tx);
      if (moved && next.nextInspectionDate !== null) await reviveInspection(source, next, next.nextInspectionDate);
      await refreshVehicle(source, row.id);
      return unique(warnings);
    }),
  );
  return { ...(await getVehicle(ctx, input, t)), warnings };
}

/** Los datos y la lectura de la venta. */
const saleReading = (vehicleId: string, date: string, km: number | null) => ({ sourceType: "sale", sourceId: vehicleId, source: "SALE", date, km }) as const;

/** Venta o baja (RF-VEH-04): queda en solo lectura, sin avisos y con sus documentos archivados. */
export async function archiveVehicle(ctx: HouseholdContext, input: In["vehicles"]["archive"], t: Translate): Promise<Out["vehicles"]["archive"]> {
  requirePermission(ctx, "vehicles.vehicle.archive");
  const disposalDate = pastDay(ctx, input.disposalDate, "disposalDate");
  await ctx.db.transaction(async (tx) => {
    const row = await writableVehicle(tx, input.vehicleId);
    const source = sourceOf(ctx, tx);
    if (input.finalOdometerKm !== undefined) {
      if (!row.tracksOdometer) throw sectionDisabled();
      await setDerivedReading(source, row.id, saleReading(row.id, disposalDate, input.finalOdometerKm));
    }
    await tx
      .updateTable("vehicles_vehicle")
      .set({ archivedAt: ctx.now, archiveReason: input.reason ?? null, disposalDate, salePriceCents: input.salePriceCents ?? null, updatedAt: ctx.now })
      .where("id", "=", row.id)
      .execute();
    // Al recuperarlo, lo que venció entretanto se declara de nuevo: esa fecha no llegó a avisar.
    await tx.updateTable("vehicles_service_plan").set({ reminderDueDate: null }).where("vehicleId", "=", row.id).execute();
    await archiveDocumentsFor(ctx, refOf("vehicle", row.id), { tx });
    await emit(ctx, "vehicles.vehicle.archived", { vehicleId: row.id, ...(input.reason === undefined ? {} : { reason: input.reason }) }, { tx, ref: refOf("vehicle", row.id), summaryParams: { name: row.name } });
    await refreshVehicle(source, row.id);
  });
  return getVehicle(ctx, input, t);
}

/**
 * Deshace el archivado: se van los datos de la venta y su lectura, que nadie podría corregir ya, y
 * vuelven los documentos que se archivaron con él. Con la matrícula en uso por otro, 409. Repetirlo no
 * hace nada.
 */
export async function restoreVehicle(ctx: HouseholdContext, input: In["vehicles"]["restore"], t: Translate): Promise<Out["vehicles"]["restore"]> {
  requirePermission(ctx, "vehicles.vehicle.archive");
  await withUniquePlate(() =>
    ctx.db.transaction(async (tx) => {
      const row = await lockVehicle(tx, input.vehicleId);
      if (row.archivedAt === null) return;
      const source = sourceOf(ctx, tx);
      await tx.updateTable("vehicles_vehicle").set({ archivedAt: null, archiveReason: null, disposalDate: null, salePriceCents: null, updatedAt: ctx.now }).where("id", "=", row.id).execute();
      await setDerivedReading(source, row.id, saleReading(row.id, todayOf(ctx), null));
      await restoreDocumentsFor(ctx, refOf("vehicle", row.id), { tx });
      await announce(ctx, tx, "restored", row);
      await refreshVehicle(source, row.id);
    }),
  );
  return getVehicle(ctx, input, t);
}

/** Tablas de registros que se van con el vehículo y el tipo de cada una. */
const CHILD_TABLES = {
  refuel: "vehicles_refuel",
  servicePlan: "vehicles_service_plan",
  serviceRecord: "vehicles_service_record",
  inspection: "vehicles_inspection",
  insurancePolicy: "vehicles_insurance_policy",
  issue: "vehicles_issue",
  taxPayment: "vehicles_tax_payment",
  fine: "vehicles_fine",
  otherCost: "vehicles_other_cost",
} as const satisfies Record<Exclude<VehiclesEntity, "vehicle" | "odometer">, string>;
const REMINDABLE: readonly VehiclesEntity[] = ["vehicle", "servicePlan", "inspection", "insurancePolicy", "taxPayment", "fine"];

/**
 * Borrado definitivo (RF-VEH-05), también de uno archivado. Se va con todo lo suyo: registros, costes
 * (sus gastos se quedan en Gastos salvo que se pida borrarlos, y los liquidados siempre), documentos,
 * avisos y enlaces de ficheros. Los gastos imputados se quedan en Gastos, sin imputar.
 */
export async function removeVehicle(ctx: HouseholdContext, input: In["vehicles"]["remove"], t: Translate): Promise<Out["vehicles"]["remove"]> {
  requirePermission(ctx, "vehicles.vehicle.delete");
  await ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const vehicle = await lockVehicle(tx, input.vehicleId);
    if (input.confirmName.trim() !== vehicle.name.trim()) throw confirmNameMismatch();
    const ref = refOf("vehicle", vehicle.id);

    // Los que registró el módulo; los imputados desde Gastos tienen otro origen.
    const costs = (await listCostsBySubject(inside, ref, undefined, t)).flatMap(({ source }) => (source.moduleId === "vehicles" ? [refOf(source.entityType as VehiclesEntity, source.entityId)] : []));
    costs.sort((a, b) => (entityRefKey(a) < entityRefKey(b) ? -1 : 1));
    // Todos los orígenes antes que ningún gasto: quien esté editando uno en Gastos toma primero el suyo.
    for (const source of costs) await lockCostSource(tx, source);
    // Las imputaciones, antes: borrar un gasto toma al final las series de recordatorios (sus documentos),
    // y quien borre a la vez uno imputado tiene ya su coste cuando las pide.
    await removeAllocationsFor(ctx, ref, { tx });
    for (const source of costs) await removeCost(inside, source, { deleteExpense: input.deleteExpenses === true });

    const refs = [ref];
    for (const [type, table] of Object.entries(CHILD_TABLES) as Array<[keyof typeof CHILD_TABLES, (typeof CHILD_TABLES)[keyof typeof CHILD_TABLES]]>) {
      const rows = await tx.selectFrom(table).select("id").where("vehicleId", "=", vehicle.id).orderBy("id").execute();
      refs.push(...rows.map((row) => refOf(type, row.id)));
    }
    await inBatches(refs, (batch) => releaseAttachments(ctx, tx, batch));
    // Las claves ajenas se llevan los registros.
    await tx.deleteFrom("vehicles_vehicle").where("id", "=", vehicle.id).execute();
    await inBatches(refs, (batch) => removeDocumentsFor(ctx, batch, { tx }));
    const source = sourceOf(ctx, tx);
    for (const item of refs) if ((REMINDABLE as readonly string[]).includes(item.entityType)) await cancelForFrom(source, item);
    await emit(ctx, "vehicles.vehicle.deleted", { vehicleId: vehicle.id, name: vehicle.name }, { tx, ref, summaryParams: { name: vehicle.name } });
  });
  return { id: input.vehicleId, deleted: true };
}

/** Sustituye los conductores habituales (RF-VEH-32); sus recordatorios pasan a los nuevos. */
export async function replaceDrivers(ctx: HouseholdContext, input: In["drivers"]["replace"], t: Translate): Promise<Out["drivers"]["replace"]> {
  requirePermission(ctx, "vehicles.vehicle.update");
  await ctx.db.transaction(async (tx) => {
    const row = await writableVehicle(tx, input.vehicleId);
    if (!(await setDrivers(tx, row.id, input.drivers, ctx.now))) return;
    await tx.updateTable("vehicles_vehicle").set({ updatedAt: ctx.now }).where("id", "=", row.id).execute();
    await announce(ctx, tx, "updated", row);
    await refreshVehicle(sourceOf(ctx, tx), row.id);
  });
  return getVehicle(ctx, input, t);
}
