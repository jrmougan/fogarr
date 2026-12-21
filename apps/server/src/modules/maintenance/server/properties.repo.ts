import { ROOM_KINDS } from "@fogarr/module-maintenance/domain/catalogs";
import type { Property, Room } from "@fogarr/module-maintenance/domain/types";
import { instantFromDb, type TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import { notFound } from "./errors";

// Filas de viviendas y estancias y sus recuentos, siempre por lotes.

export const selectProperties = (db: TenantDb) => db.selectFrom("maintenance_property").selectAll();
export type PropertyRow = Awaited<ReturnType<ReturnType<typeof selectProperties>["executeTakeFirstOrThrow"]>>;
export const selectRooms = (db: TenantDb) => db.selectFrom("maintenance_room").selectAll();
type RoomRow = Awaited<ReturnType<ReturnType<typeof selectRooms>["executeTakeFirstOrThrow"]>>;

/** La vivienda, BLOQUEADA hasta el final de la transacción (espera a quien le esté añadiendo algo). */
export async function lockProperty(tx: TenantDb, propertyId: string): Promise<PropertyRow> {
  const row = await selectProperties(tx).where("id", "=", propertyId).forUpdate().executeTakeFirst();
  if (!row) throw notFound("Vivienda");
  return row;
}

/** Elementos sin retirar de unas estancias. */
async function assetsByRoom(db: TenantDb, roomIds: readonly string[]): Promise<Map<string, number>> {
  if (roomIds.length === 0) return new Map();
  const rows = await db
    .selectFrom("maintenance_asset")
    .select((eb) => ["roomId", eb.cast<number>(eb.fn.countAll(), "int4").as("count")])
    .where("roomId", "in", roomIds)
    .where("status", "<>", "RETIRED")
    .groupBy("roomId")
    .execute();
  return new Map(rows.flatMap((row) => (row.roomId === null ? [] : [[row.roomId, row.count] as const])));
}

export async function toRooms(db: TenantDb, rows: readonly RoomRow[], t: Translate): Promise<Room[]> {
  const counts = await assetsByRoom(db, rows.map((row) => row.id));
  return rows.map((row) => ({
    id: row.id,
    propertyId: row.propertyId,
    name: row.name,
    kindKey: row.kindKey,
    kindName: row.kindKey === null ? null : t(`maintenance.roomKind.${(ROOM_KINDS as readonly string[]).includes(row.kindKey) ? row.kindKey : "other"}`),
    floor: row.floor,
    sortOrder: row.sortOrder,
    assetCount: counts.get(row.id) ?? 0,
  }));
}

/** Estancias en su orden. */
export const findRooms = (db: TenantDb, propertyIds: readonly string[]) =>
  selectRooms(db).where("propertyId", "in", propertyIds).orderBy("sortOrder").orderBy("id").execute();

export async function toProperties(db: TenantDb, rows: readonly PropertyRow[], t: Translate): Promise<Property[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [roomRows, assets, tasks, interventions, issues, contracts] = await Promise.all([
    findRooms(db, ids),
    db
      .selectFrom("maintenance_asset")
      .select((eb) => ["propertyId", "status", eb.cast<number>(eb.fn.countAll(), "int4").as("count")])
      .where("propertyId", "in", ids)
      .groupBy(["propertyId", "status"])
      .execute(),
    db
      .selectFrom("maintenance_task")
      .select((eb) => ["propertyId", "status", eb.cast<number>(eb.fn.countAll(), "int4").as("count")])
      .where("propertyId", "in", ids)
      .groupBy(["propertyId", "status"])
      .execute(),
    db.selectFrom("maintenance_intervention").select("propertyId").distinct().where("propertyId", "in", ids).execute(),
    db.selectFrom("maintenance_issue").select("propertyId").distinct().where("propertyId", "in", ids).execute(),
    // También los de baja: borrar la vivienda perdería sus recibos.
    db.selectFrom("maintenance_contract").select("propertyId").distinct().where("propertyId", "in", ids).execute(),
  ]);
  const rooms = await toRooms(db, roomRows, t);
  const used = new Set([...assets, ...tasks, ...interventions, ...issues, ...contracts].map((row) => row.propertyId));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    tenure: row.tenure,
    isDefault: row.isDefault,
    city: row.city,
    sortOrder: row.sortOrder,
    archivedAt: instantFromDb(row.archivedAt),
    addressLine: row.addressLine,
    postalCode: row.postalCode,
    country: row.country,
    cadastralRef: row.cadastralRef,
    builtYear: row.builtYear,
    surfaceM2: row.surfaceM2,
    notes: row.notes,
    rooms: rooms.filter((room) => room.propertyId === row.id),
    assetCount: assets.filter((entry) => entry.propertyId === row.id && entry.status !== "RETIRED").reduce((sum, entry) => sum + entry.count, 0),
    activeTaskCount: tasks.find((entry) => entry.propertyId === row.id && entry.status === "ACTIVE")?.count ?? 0,
    isEmpty: !used.has(row.id),
  }));
}
