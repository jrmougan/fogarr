import { z } from "zod";
import { COST_NOT_LINKED_REASONS, costSchema } from "@fogarr/core/contract";
import { openEnum } from "@fogarr/core/lib/open-enum";
import { inspectionSchema, insurancePolicySchema, refuelSchema, serviceRecordSchema, VEHICLE_WARNINGS } from "../domain/types";

// Esquemas de «Vehículos» que llevan dentro uno del contrato del núcleo: `domain/` no puede
// importarlo. El resto está en `domain/types.ts`.

/** Un registro con su coste completo (`<CostBadge>`). */
const withCost = { cost: costSchema.nullable(), warnings: z.array(openEnum(VEHICLE_WARNINGS)) };
export const refuelDetailSchema = refuelSchema.extend(withCost);
export type RefuelDetail = z.infer<typeof refuelDetailSchema>;
export const serviceRecordDetailSchema = serviceRecordSchema.extend(withCost);
export type ServiceRecordDetail = z.infer<typeof serviceRecordDetailSchema>;
export const inspectionDetailSchema = inspectionSchema.extend(withCost);
export type InspectionDetail = z.infer<typeof inspectionDetailSchema>;
export const policyDetailSchema = insurancePolicySchema.extend(withCost);
export type PolicyDetail = z.infer<typeof policyDetailSchema>;

/**
 * Alta de un repostaje. Sin el coste completo: esta respuesta se guarda 30 días para repetirla
 * (`offline: true`). `expenseNotCreated`: por qué el coste no pasó a Gastos.
 */
export const refuelWrittenSchema = refuelSchema.extend({ warnings: withCost.warnings, expenseNotCreated: openEnum(COST_NOT_LINKED_REASONS).nullable() });
export type RefuelWritten = z.infer<typeof refuelWrittenSchema>;
