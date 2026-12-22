import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import { ASSET_CATEGORY_KEYS } from "@fogarr/module-maintenance/domain/catalogs";
import { sql } from "kysely";
import { sumAllocatedCosts } from "@/core/costs";
import { sumInt } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";

// Informe de costes (RF-MAN-42): SOLO la suma de `costCents` de los trabajos, de `amountCents` de los
// recibos y de los gastos imputados a una vivienda o a un elemento (RF-NUC-174) del filtro. Un gasto se imputa a una
// sola entidad: el de un elemento no se repite en su vivienda. El precio de compra de un elemento no entra.

type In = InferContractRouterInputs<typeof maintenanceContract>["reports"];
type Out = InferContractRouterOutputs<typeof maintenanceContract>["reports"];
type Input = In["costs"] & { groupBy: NonNullable<In["costs"]["groupBy"]> };
interface Group {
  key: string;
  name: string | null;
  cents: number;
}

/** Trabajos y gastos imputados sin elemento, y recibos en los grupos donde no tienen sitio. */
const NO_ASSET = "none";
const CONTRACTS = "contracts";

async function interventionGroups(ctx: HouseholdContext, { groupBy, propertyId, from, to }: Input): Promise<Group[]> {
  let query = ctx.db
    .selectFrom("maintenance_intervention")
    .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_intervention.propertyId")
    .leftJoin("maintenance_asset", "maintenance_asset.id", "maintenance_intervention.assetId")
    .where("maintenance_intervention.costCents", "is not", null);
  if (propertyId !== undefined) query = query.where("maintenance_intervention.propertyId", "=", propertyId);
  if (from !== undefined) query = query.where("maintenance_intervention.performedOn", ">=", from);
  if (to !== undefined) query = query.where("maintenance_intervention.performedOn", "<=", to);
  const rows = await query
    .select((eb) => {
      const none = sql.lit(NO_ASSET);
      const id = {
        asset: sql<string>`coalesce(${eb.ref("maintenance_asset.id")}, ${none})`,
        category: sql<string>`coalesce(${eb.ref("maintenance_asset.categoryKey")}, ${none})`,
        year: sql<string>`extract(year from ${eb.ref("maintenance_intervention.performedOn")})::int::text`,
        property: sql<string>`${eb.ref("maintenance_property.id")}`,
      }[groupBy];
      const name = groupBy === "asset" ? eb.fn.min("maintenance_asset.name") : eb.fn.min("maintenance_property.name");
      return [id.as("key"), name.as("name"), sumInt(eb, "maintenance_intervention.costCents").as("cents")];
    })
    .groupBy("key")
    .execute();
  return rows;
}

async function billGroups(ctx: HouseholdContext, { groupBy, propertyId, from, to }: Input): Promise<Group[]> {
  if (!ctx.can("maintenance.contract.read")) return [];
  let query = ctx.db
    .selectFrom("maintenance_contract_bill")
    .innerJoin("maintenance_contract", "maintenance_contract.id", "maintenance_contract_bill.contractId")
    .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_contract.propertyId");
  if (propertyId !== undefined) query = query.where("maintenance_contract.propertyId", "=", propertyId);
  if (from !== undefined) query = query.where("maintenance_contract_bill.issuedOn", ">=", from);
  if (to !== undefined) query = query.where("maintenance_contract_bill.issuedOn", "<=", to);
  const rows = await query
    .select((eb) => {
      const contracts = sql<string>`${sql.lit(CONTRACTS)}::text`;
      const id = {
        asset: contracts,
        category: contracts,
        year: sql<string>`extract(year from ${eb.ref("maintenance_contract_bill.issuedOn")})::int::text`,
        property: sql<string>`${eb.ref("maintenance_property.id")}`,
      }[groupBy];
      return [id.as("key"), eb.fn.min("maintenance_property.name").as("name"), sumInt(eb, "maintenance_contract_bill.amountCents").as("cents")];
    })
    .groupBy("key")
    .execute();
  return rows;
}

/** Lo imputado a la propia vivienda va, por elemento y por categoría, con los trabajos sin elemento. */
async function allocatedToProperties(ctx: HouseholdContext, { groupBy, propertyId, from, to }: Input): Promise<Group[]> {
  const costs = await sumAllocatedCosts(ctx, { moduleId: "maintenance", entityType: "property" }, { from, to, entityId: propertyId });
  if (costs.length === 0) return [];
  const rows = await ctx.db.selectFrom("maintenance_property").select(["id", "name"]).where("id", "in", [...new Set(costs.map((cost) => cost.entityId))]).execute();
  const names = new Map(rows.map((row) => [row.id, row.name]));
  return costs.map(({ entityId, year, totalCents: cents }) => ({ key: { asset: NO_ASSET, category: NO_ASSET, year: String(year), property: entityId }[groupBy], name: names.get(entityId) ?? null, cents }));
}

/** Un gasto imputado a un elemento cuenta en la vivienda en la que está HOY. */
async function allocatedToAssets(ctx: HouseholdContext, { groupBy, propertyId, from, to }: Input): Promise<Group[]> {
  const costs = await sumAllocatedCosts(ctx, { moduleId: "maintenance", entityType: "asset" }, { from, to });
  if (costs.length === 0) return [];
  const rows = await ctx.db
    .selectFrom("maintenance_asset")
    .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_asset.propertyId")
    .select(["maintenance_asset.id", "maintenance_asset.name", "maintenance_asset.categoryKey", "maintenance_asset.propertyId", "maintenance_property.name as propertyName"])
    .where("maintenance_asset.id", "in", [...new Set(costs.map((cost) => cost.entityId))])
    .execute();
  const assets = new Map(rows.map((row) => [row.id, row]));
  return costs.flatMap(({ entityId, year, totalCents: cents }): Group[] => {
    const asset = assets.get(entityId);
    if (!asset || (propertyId !== undefined && asset.propertyId !== propertyId)) return [];
    const key = { asset: asset.id, category: asset.categoryKey, year: String(year), property: asset.propertyId }[groupBy];
    return [{ key, name: groupBy === "asset" ? asset.name : asset.propertyName, cents }];
  });
}

function labelOf(groupBy: Input["groupBy"], key: string, name: string | null, t: Translate): string {
  if (groupBy === "year") return key;
  if (groupBy === "asset" || groupBy === "category") {
    if (key === NO_ASSET) return t("maintenance.report.none");
    if (key === CONTRACTS) return t("maintenance.report.contracts");
  }
  if (groupBy === "category") return t(`maintenance.assetCategory.${ASSET_CATEGORY_KEYS.includes(key) ? key : "other"}`);
  return name ?? "";
}

export async function getCostReport(ctx: HouseholdContext, filter: In["costs"], t: Translate): Promise<Out["costs"]> {
  requirePermission(ctx, "maintenance.intervention.readCosts");
  const input: Input = { ...filter, groupBy: filter.groupBy ?? "asset" };
  const { groupBy } = input;
  const interventions = await interventionGroups(ctx, input);
  const bills = await billGroups(ctx, input);
  const allocated = [...(await allocatedToProperties(ctx, input)), ...(await allocatedToAssets(ctx, input))];
  const rows = new Map<string, Out["costs"]["rows"][number]>();
  const add = (groups: readonly Group[], field: "interventionsCents" | "billsCents" | "allocatedCents") => {
    for (const { key, name, cents } of groups) {
      if (cents === 0) continue;
      const row = rows.get(key) ?? { key, label: labelOf(groupBy, key, name, t), interventionsCents: 0, billsCents: 0, allocatedCents: 0, totalCents: 0 };
      rows.set(key, { ...row, [field]: (row[field] ?? 0) + cents, totalCents: row.totalCents + cents });
    }
  };
  add(interventions, "interventionsCents");
  add(bills, "billsCents");
  add(allocated, "allocatedCents");
  const sorted = [...rows.values()].sort((a, b) => (groupBy === "year" ? Number(b.key) - Number(a.key) : b.totalCents - a.totalCents || a.label.localeCompare(b.label) || (a.key < b.key ? -1 : 1)));
  return { currency: ctx.household.currency, rows: sorted, totalCents: sorted.reduce((total, row) => total + row.totalCents, 0) };
}
