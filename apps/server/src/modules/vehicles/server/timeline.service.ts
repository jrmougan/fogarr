import { sql } from "kysely";
import { TIMELINE_KINDS, type TimelineKind } from "@fogarr/module-vehicles/domain/enums";
import type { TimelineItem } from "@fogarr/module-vehicles/domain/types";
import { DEFAULT_PAGE_LIMIT, type PageQuery } from "@fogarr/core/contract";
import type { PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { contactRefs, readVehicle } from "./common";
import type { In, Out } from "./contract-types";
import { invalid } from "./errors";
import { readSettings } from "./read-settings";
import { PATHS } from "./resolvers";

// Historial unificado de un vehículo (apartado 5). Primero, qué entradas tocan en la página: una unión de
// todas las tablas con solo su fecha, ordenada y cortada en PostgreSQL. Después, los datos de esas, con
// una lectura por tipo. El orden es (fecha, alta, id): estable aunque se apunten cosas entre dos páginas.

/** Lecturas que no salen de otro registro: las de un repostaje o una ITV ya están en su entrada. */
const OWN_READINGS = ["MANUAL", "REPLACEMENT", "PURCHASE", "SALE"] as const;

/** Las entradas de un tipo. */
function keysOf(db: TenantDb, vehicleId: string, kind: TimelineKind) {
  const as = sql.lit<string>(kind).as("kind");
  switch (kind) {
    case "REFUEL":
      return db.selectFrom("vehicles_refuel").select(["id", "refuelDate as date", "createdAt", as]).where("vehicleId", "=", vehicleId);
    case "SERVICE":
      return db.selectFrom("vehicles_service_record").select(["id", "serviceDate as date", "createdAt", as]).where("vehicleId", "=", vehicleId);
    case "INSPECTION":
      return db.selectFrom("vehicles_inspection").select(["id", "inspectionDate as date", "createdAt", as]).where("vehicleId", "=", vehicleId);
    // Un seguro, el día en que se pagó; si no se sabe cuánto costó, el día en que empieza.
    case "INSURANCE":
      return db
        .selectFrom("vehicles_insurance_policy")
        .select((eb) => ["id", eb.fn.coalesce("paidOn", "startDate").as("date"), "createdAt", as])
        .where("vehicleId", "=", vehicleId);
    // Uno pendiente no ha pasado todavía: está en «Próximamente».
    case "TAX":
      return db
        .selectFrom("vehicles_tax_payment")
        .select((eb) => ["id", eb.ref("paidOn").$notNull().as("date"), "createdAt", as])
        .where("vehicleId", "=", vehicleId)
        .where("paidOn", "is not", null);
    case "FINE":
      return db.selectFrom("vehicles_fine").select(["id", "offenseDate as date", "createdAt", as]).where("vehicleId", "=", vehicleId);
    case "OTHER_COST":
      return db.selectFrom("vehicles_other_cost").select(["id", "costDate as date", "createdAt", as]).where("vehicleId", "=", vehicleId);
    case "ISSUE":
      return db.selectFrom("vehicles_issue").select(["id", "occurredDate as date", "createdAt", as]).where("vehicleId", "=", vehicleId);
    case "ODOMETER":
      return db.selectFrom("vehicles_odometer_reading").select(["id", "readingDate as date", "createdAt", as]).where("vehicleId", "=", vehicleId).where("source", "in", [...OWN_READINGS]);
  }
}

interface Key {
  id: string;
  kind: string;
  date: PlainDate;
  createdAt: Date;
}

/** Cursor por valor, no por fila: vale aunque se borre la última entrada de la página anterior. */
const cursorOf = ({ date, createdAt, id }: Key) => `${date}_${createdAt.getTime()}_${id}`;
function parseCursor(value: string | undefined): Omit<Key, "kind"> | null {
  if (value === undefined) return null;
  const match = /^(\d{4}-\d{2}-\d{2})_(\d{1,15})_([A-Za-z0-9_-]+)$/.exec(value);
  if (!match || Number.isNaN(Date.parse(match[1] as string))) throw invalid("cursor", "Cursor no válido");
  return { date: match[1] as PlainDate, createdAt: new Date(Number(match[2])), id: match[3] as string };
}

async function pageKeys(db: TenantDb, vehicleId: string, kinds: readonly TimelineKind[], cursor: Omit<Key, "kind"> | null, limit: number): Promise<Key[]> {
  const [first, ...rest] = kinds.map((kind) => keysOf(db, vehicleId, kind));
  if (!first) return [];
  let query = db.selectFrom(rest.reduce((all, next) => all.unionAll(next), first).as("entry")).select(["entry.id", "entry.kind", "entry.date", "entry.createdAt"]);
  if (cursor) {
    query = query.where((eb) =>
      eb.or([
        eb("entry.date", "<", cursor.date),
        eb.and([eb("entry.date", "=", cursor.date), eb("entry.createdAt", "<", cursor.createdAt)]),
        eb.and([eb("entry.date", "=", cursor.date), eb("entry.createdAt", "=", cursor.createdAt), eb("entry.id", "<", cursor.id)]),
      ]),
    );
  }
  return query.orderBy("entry.date", "desc").orderBy("entry.createdAt", "desc").orderBy("entry.id", "desc").limit(limit).execute();
}

type Entry = Omit<TimelineItem, "kind" | "date">;

/** Lo que se enseña de cada entrada de un tipo. */
async function entriesOf(ctx: HouseholdContext, vehicleId: string, kind: TimelineKind, ids: readonly string[], profile: string, t: Translate): Promise<Entry[]> {
  const { db } = ctx;
  const list = [...ids];
  switch (kind) {
    case "REFUEL": {
      const rows = await db.selectFrom("vehicles_refuel").select(["id", "energyKind", "station", "amountCents", "odometerKm"]).where("id", "in", list).execute();
      return rows.map(({ energyKind, station, ...row }) => ({ ...row, title: t(energyKind === "ELECTRICITY" ? "vehicles.refuel.charge" : "vehicles.refuel.refuel"), subtitle: station, path: PATHS.refuel(vehicleId, row.id) }));
    }
    case "SERVICE": {
      const rows = await db.selectFrom("vehicles_service_record").select(["id", "title", "kind", "amountCents", "odometerKm"]).where("id", "in", list).execute();
      return rows.map(({ kind: serviceKind, ...row }) => ({ ...row, subtitle: t(`vehicles.serviceKind.${serviceKind}`), path: PATHS.serviceRecord(vehicleId, row.id) }));
    }
    case "INSPECTION": {
      const rows = await db.selectFrom("vehicles_inspection").select(["id", "result", "amountCents", "odometerKm"]).where("id", "in", list).execute();
      return rows.map(({ result, ...row }) => ({ ...row, title: t(`vehicles.profile.${profile}.inspectionName`), subtitle: t(`vehicles.inspectionResult.${result}`), path: PATHS.inspection(vehicleId, row.id) }));
    }
    case "INSURANCE": {
      const rows = await db.selectFrom("vehicles_insurance_policy").select(["id", "insurerContactId", "amountCents"]).where("id", "in", list).execute();
      const contact = await contactRefs(ctx, rows.map((row) => row.insurerContactId));
      return rows.map(({ insurerContactId, ...row }) => ({ ...row, title: t("vehicles.entity.insurancePolicy"), subtitle: contact(insurerContactId)?.name ?? null, odometerKm: null, path: PATHS.insurancePolicy(vehicleId, row.id) }));
    }
    case "TAX": {
      const rows = await db.selectFrom("vehicles_tax_payment").select(["id", "year", "municipality", "amountCents"]).where("id", "in", list).execute();
      return rows.map(({ year, municipality, ...row }) => ({ ...row, title: t(`vehicles.due.taxOf.${profile}`, { year: String(year) }), subtitle: municipality, odometerKm: null, path: PATHS.taxPayment(vehicleId, row.id) }));
    }
    // El importe, solo si se ha pagado: es lo que cuenta como coste.
    case "FINE": {
      const rows = await db.selectFrom("vehicles_fine").select(["id", "status", "amountCents"]).where("id", "in", list).execute();
      return rows.map(({ status, ...row }) => ({ ...row, title: t("vehicles.entity.fine"), subtitle: t(`vehicles.fineStatus.${status}`), odometerKm: null, path: PATHS.fine(vehicleId, row.id) }));
    }
    case "OTHER_COST": {
      const rows = await db.selectFrom("vehicles_other_cost").select(["id", "kind", "description as title", "amountCents", "odometerKm"]).where("id", "in", list).execute();
      return rows.map(({ kind: costKind, ...row }) => ({ ...row, subtitle: t(`vehicles.otherCostKind.${costKind}`), path: PATHS.otherCost(vehicleId, row.id) }));
    }
    case "ISSUE": {
      const rows = await db.selectFrom("vehicles_issue").select(["id", "title", "status", "odometerKm"]).where("id", "in", list).execute();
      return rows.map(({ status, ...row }) => ({ ...row, subtitle: t(`vehicles.issueStatus.${status}`), amountCents: null, path: PATHS.issue(vehicleId, row.id) }));
    }
    case "ODOMETER": {
      const rows = await db.selectFrom("vehicles_odometer_reading").select(["id", "source", "note", "odometerKm"]).where("id", "in", list).execute();
      return rows.map(({ source, note, ...row }) => ({ ...row, title: t(`vehicles.odometerSource.${source}`), subtitle: note, amountCents: null, path: `/vehicles/${vehicleId}/odometer` }));
    }
  }
}

export async function listTimeline(ctx: HouseholdContext, input: In["timeline"]["list"] & PageQuery, t: Translate): Promise<Out["timeline"]["list"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const { id: vehicleId } = await readVehicle(ctx, input.vehicleId);
  const cursor = parseCursor(input.cursor);
  const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
  const kinds = input.kind === undefined ? TIMELINE_KINDS : [input.kind];
  const [keys, { countryProfile }] = await Promise.all([pageKeys(ctx.db, vehicleId, kinds, cursor, limit + 1), readSettings(ctx.db)]);
  const page = keys.slice(0, limit);
  const found = await Promise.all(
    kinds.map(async (kind) => {
      const ids = page.filter((key) => key.kind === kind).map((key) => key.id);
      const entries = ids.length === 0 ? [] : await entriesOf(ctx, vehicleId, kind, ids, countryProfile, t);
      return [kind, new Map(entries.map((entry) => [entry.id, entry]))] as const;
    }),
  );
  const byKind = new Map<string, Map<string, Entry>>(found);
  const last = page.at(-1);
  return {
    // Lo que se borre entre las dos lecturas no sale.
    items: page.flatMap(({ kind, id, date }): TimelineItem[] => {
      const entry = byKind.get(kind)?.get(id);
      return entry ? [{ kind, date, ...entry }] : [];
    }),
    nextCursor: keys.length > limit && last ? cursorOf(last) : null,
  };
}
