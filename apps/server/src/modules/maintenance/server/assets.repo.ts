import { sql, type Expression, type ExpressionBuilder, type SqlBool } from "kysely";
import type { PageQuery } from "@fogarr/core/contract";
import { DEFAULT_PAGE_LIMIT } from "@fogarr/core/contract";
import { normalizeText } from "@fogarr/core/lib/text";
import type { ASSET_SORTS, MaintenanceAssetStatus } from "@fogarr/module-maintenance/domain/types";
import type { TenantDatabase, TenantDb } from "@/core/db";
import { notFound } from "./errors";

// Filas del inventario: con su vivienda y su estancia, y el listado paginado (RF-MAN-08 y RF-MAN-09).

export type AssetSort = (typeof ASSET_SORTS)[number];
export interface AssetFilter extends PageQuery {
  propertyId?: string | undefined;
  roomId?: string | undefined;
  categoryKey?: string | undefined;
  status?: MaintenanceAssetStatus | undefined;
  q?: string | undefined;
  sort?: AssetSort | undefined;
}

const joined = (db: TenantDb) =>
  db
    .selectFrom("maintenance_asset")
    .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_asset.propertyId")
    .leftJoin("maintenance_room", "maintenance_room.id", "maintenance_asset.roomId");

export const selectAssets = (db: TenantDb) =>
  joined(db).selectAll("maintenance_asset").select(["maintenance_property.name as propertyName", "maintenance_room.name as roomName"]);
export type AssetRow = Awaited<ReturnType<ReturnType<typeof selectAssets>["executeTakeFirstOrThrow"]>>;

export async function findAsset(db: TenantDb, assetId: string): Promise<AssetRow> {
  const row = await selectAssets(db).where("maintenance_asset.id", "=", assetId).executeTakeFirst();
  if (!row) throw notFound("Elemento");
  return row;
}

/** El elemento BLOQUEADO, y su vivienda sujeta para que no se archive a medias. */
export async function lockAsset(tx: TenantDb, assetId: string) {
  const row = await tx.selectFrom("maintenance_asset").selectAll().where("id", "=", assetId).forUpdate().executeTakeFirst();
  if (!row) throw notFound("Elemento");
  await tx.selectFrom("maintenance_property").select("id").where("id", "=", row.propertyId).forKeyShare().execute();
  return row;
}

/** Lo que se busca: nombre, marca, modelo y número de serie, en minúsculas y sin tildes. */
export const assetSearchText = (row: { name: string; brand?: string | null | undefined; model?: string | null | undefined; serialNumber?: string | null | undefined }): string =>
  normalizeText([row.name, row.brand, row.model, row.serialNumber].filter(Boolean).join(" "));

const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

type Builder = ExpressionBuilder<TenantDatabase, "maintenance_asset" | "maintenance_property" | "maintenance_room">;

/**
 * Columnas de cada orden, todas sin nulos y acabadas en `id`. `searchText` empieza por el nombre:
 * ordena por él sin mirar tildes ni mayúsculas. Por estancia: vivienda, estancia en su orden y, al
 * final, lo que no tiene ninguna. (`keysetPage` solo ordena por columnas de una tabla.)
 */
function sortKeys(eb: Builder, sort: AssetSort): Expression<unknown>[] {
  const byName = [eb.ref("maintenance_asset.searchText"), eb.ref("maintenance_asset.id")];
  if (sort === "category") return [eb.ref("maintenance_asset.categoryKey"), ...byName];
  if (sort === "name") return byName;
  return [
    eb.ref("maintenance_property.sortOrder"),
    eb.ref("maintenance_property.id"),
    sql<number>`(${eb.ref("maintenance_asset.roomId")} is null)::int`,
    sql<number>`coalesce(${eb.ref("maintenance_room.sortOrder")}, 0)`,
    sql<string>`coalesce(${eb.ref("maintenance_room.id")}, '')`,
    ...byName,
  ];
}

/** Una página del inventario, con una fila de más (`toPage`). */
export async function findAssetPage(db: TenantDb, filter: AssetFilter): Promise<AssetRow[]> {
  const sort = filter.sort ?? "name";
  let query = selectAssets(db);
  query = filter.status === undefined ? query.where("maintenance_asset.status", "<>", "RETIRED") : query.where("maintenance_asset.status", "=", filter.status);
  // Lo de una vivienda archivada, solo pidiéndola.
  query = filter.propertyId === undefined ? query.where("maintenance_property.archivedAt", "is", null) : query.where("maintenance_asset.propertyId", "=", filter.propertyId);
  if (filter.roomId !== undefined) query = query.where("maintenance_asset.roomId", "=", filter.roomId);
  if (filter.categoryKey !== undefined) query = query.where("maintenance_asset.categoryKey", "=", filter.categoryKey);
  const text = normalizeText(filter.q ?? "");
  if (text.length > 0) query = query.where("maintenance_asset.searchText", "like", likePattern(text));

  if (filter.cursor !== undefined) {
    const cursor = (await joined(db)
      .select((eb) => sortKeys(eb as unknown as Builder, sort).map((key, index) => sql<string | number>`${key}`.as(`k${index}`)))
      .where("maintenance_asset.id", "=", filter.cursor)
      .executeTakeFirst()) as Record<string, string | number> | undefined;
    // Un cursor de otro hogar, o de un elemento ya borrado: nada más.
    if (!cursor) return [];
    query = query.where((eb) => {
      const keys = sortKeys(eb as unknown as Builder, sort);
      const at = (index: number) => cursor[`k${index}`] as string | number;
      const branches = keys.map((key, index): Expression<SqlBool> => eb.and([...keys.slice(0, index).map((previous, before) => eb(previous, "=", at(before))), eb(key, ">", at(index))]));
      return eb.or(branches);
    });
  }
  return query
    .orderBy((eb) => sql`${sql.join(sortKeys(eb as unknown as Builder, sort))}`)
    .limit((filter.limit ?? DEFAULT_PAGE_LIMIT) + 1)
    .execute();
}
