import { sql } from "kysely";
import type { Bill } from "@fogarr/module-maintenance/domain/types";
import { entityRefKey } from "@fogarr/core/kernel";
import { listForMany } from "@/core/attachments";
import { sumInt, type TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { canReadCosts } from "./common";
import { billRef } from "./contract-records";

// Filas de recibos (RF-MAN-47), para sus rutas y para la ficha del contrato.

const COLUMNS = [
  "id",
  "contractId",
  "periodStart",
  "periodEnd",
  "issuedOn",
  "amountCents",
  "consumptionMilli",
  "consumptionUnit",
  "notes",
  "createdByMemberId",
  "createdAt",
  "updatedAt",
] as const;
export const billQuery = (db: TenantDb) => db.selectFrom("maintenance_contract_bill").select(COLUMNS);
export type BillRow = Awaited<ReturnType<ReturnType<typeof billQuery>["execute"]>>[number];

/** De lo último a lo más antiguo. */
export const LATEST_BILLS_FIRST = [
  { column: "issuedOn", direction: "desc" },
  { column: "createdAt", direction: "desc" },
  { column: "id", direction: "desc" },
] as const;

export async function toBills(ctx: HouseholdContext, rows: readonly BillRow[]): Promise<Bill[]> {
  if (rows.length === 0) return [];
  const contracts = await ctx.db.selectFrom("maintenance_contract").select(["id", "name"]).where("id", "in", [...new Set(rows.map((row) => row.contractId))]).execute();
  const names = new Map(contracts.map((contract) => [contract.id, contract.name]));
  const attachments = await listForMany(ctx, rows.map((row) => billRef(row.id)));
  const costs = canReadCosts(ctx);
  return rows.map((row) => ({
    id: row.id,
    contractId: row.contractId,
    contractName: names.get(row.contractId) ?? "",
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    issuedOn: row.issuedOn,
    amountCents: costs ? row.amountCents : null,
    currency: ctx.household.currency,
    consumptionMilli: row.consumptionMilli,
    // El servidor solo guarda las unidades del contrato de la API.
    consumptionUnit: row.consumptionUnit as Bill["consumptionUnit"],
    notes: row.notes,
    attachmentCount: new Set((attachments.get(entityRefKey(billRef(row.id))) ?? []).map((item) => item.id)).size,
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** Coste y consumo de un contrato por año, del último al más antiguo; `null` sin permiso de costes. */
export async function billsByYear(ctx: HouseholdContext, contractId: string) {
  if (!canReadCosts(ctx)) return null;
  const rows = await ctx.db
    .selectFrom("maintenance_contract_bill")
    .select((eb) => [
      sql<number>`extract(year from ${eb.ref("issuedOn")})::int`.as("year"),
      sumInt(eb, "amountCents").as("totalCents"),
      sumInt(eb, "consumptionMilli").as("consumptionMilli"),
      eb.fn.min("consumptionUnit").as("unit"),
      eb.fn.max("consumptionUnit").as("otherUnit"),
    ])
    .where("contractId", "=", contractId)
    .groupBy("year")
    .orderBy("year", "desc")
    .execute();
  return rows.map(({ year, totalCents, consumptionMilli, unit, otherUnit }) => {
    // Kilovatios y metros cúbicos no se suman: ese año, sin consumo.
    const comparable = unit !== null && unit === otherUnit;
    return { year, totalCents, consumptionMilli: comparable ? consumptionMilli : null, consumptionUnit: comparable ? (unit as Bill["consumptionUnit"]) : null };
  });
}
