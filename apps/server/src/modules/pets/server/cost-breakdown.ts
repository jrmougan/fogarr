import type { PetCostOrigin } from "@fogarr/module-pets/domain/enums";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { sumInt } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { invalid } from "./errors";

// Lo gastado, sumado UNA vez y en un solo sitio (RF-MAS-113 y RF-MAS-114): del total de aquí salen el desglose
// de la ficha y el resumen, así que siempre cuadran.

export interface CostGroup {
  subjectType: string;
  subjectId: string;
  origin: PetCostOrigin;
  amountCents: number;
}

/** El rango pedido, con `null` en lo que no se acota. */
export function rangeOf(input: { from?: PlainDate | undefined; to?: PlainDate | undefined }): { from: PlainDate | null; to: PlainDate | null } {
  const { from = null, to = null } = input;
  if (from !== null && to !== null && from > to) throw invalid("to", "El rango termina antes de empezar");
  return { from, to };
}

function originOf(row: { sourceModule: string; sourceType: string; kind: string | null }): PetCostOrigin {
  // Un gasto imputado desde Gastos: su origen es el propio gasto.
  if (row.sourceModule !== "pets") return "ALLOCATED";
  if (row.sourceType === "supplyPurchase") return "SUPPLY";
  if (row.sourceType === "serviceRecord") return row.kind === "INSURANCE_PREMIUM" ? "INSURANCE" : "SERVICE";
  return "VET";
}

/** Los costes del núcleo apuntados a Mascotas (o solo a una), por quién los causa y de dónde salen. */
export async function costGroups(ctx: HouseholdContext, range: { from: PlainDate | null; to: PlainDate | null }, petId?: string): Promise<CostGroup[]> {
  let query = ctx.db.selectFrom("core_cost").leftJoin("pets_service_record", "pets_service_record.id", "core_cost.sourceId").where("core_cost.subjectModule", "=", "pets");
  if (petId !== undefined) query = query.where("core_cost.subjectType", "=", "pet").where("core_cost.subjectId", "=", petId);
  if (range.from !== null) query = query.where("core_cost.date", ">=", range.from);
  if (range.to !== null) query = query.where("core_cost.date", "<=", range.to);
  const rows = await query
    .select((eb) => ["core_cost.subjectType", "core_cost.subjectId", "core_cost.sourceModule", "core_cost.sourceType", "pets_service_record.kind", sumInt(eb, "core_cost.amountCents").as("amountCents")])
    .groupBy(["core_cost.subjectType", "core_cost.subjectId", "core_cost.sourceModule", "core_cost.sourceType", "pets_service_record.kind"])
    .execute();
  return rows.map((row) => ({ subjectType: row.subjectType, subjectId: row.subjectId, origin: originOf(row), amountCents: row.amountCents }));
}

export const totalOf = (groups: readonly CostGroup[]): number => groups.reduce((sum, group) => sum + group.amountCents, 0);
