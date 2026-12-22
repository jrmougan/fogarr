import { z } from "zod";
import { attachmentSchema, COST_NOT_LINKED_REASONS, costSchema } from "@fogarr/core/contract";
import { openEnum } from "@fogarr/core/lib/open-enum";
import { fineSchema, inspectionSchema, insurancePolicySchema, otherCostSchema, refuelSchema, serviceRecordSchema, taxPaymentSchema, VEHICLE_WARNINGS } from "../domain/types";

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
export const taxPaymentDetailSchema = taxPaymentSchema.extend(withCost);
export type TaxPaymentDetail = z.infer<typeof taxPaymentDetailSchema>;
/** Al pagar: con el pendiente del año siguiente, si se ha creado. */
export const taxPaidSchema = taxPaymentDetailSchema.extend({ next: taxPaymentSchema.nullable() });
export const fineDetailSchema = fineSchema.extend(withCost);
export type FineDetail = z.infer<typeof fineDetailSchema>;
export const otherCostDetailSchema = otherCostSchema.extend(withCost);
export type OtherCostDetail = z.infer<typeof otherCostDetailSchema>;

/** Un papel de la ficha: un documento del archivador (`core`) o un registro con sus ficheros. */
const paperSchema = z.object({
  moduleId: openEnum(["core", "vehicles"]),
  entityType: z.string(),
  entityId: z.string(),
  /** Ya traducido. */
  title: z.string(),
  date: z.string().nullable(),
  path: z.string(),
  attachments: z.array(attachmentSchema),
});
export type Paper = z.infer<typeof paperSchema>;
/** Vista «Papeles» (RF-VEH-31). */
export const papersSchema = z.object({
  /** Permiso de circulación, ficha técnica y póliza vigente. */
  pinned: z.array(paperSchema),
  /** Los demás documentos vivos del vehículo. */
  documents: z.array(paperSchema),
  /** Registros con ficheros, del más reciente al más antiguo; los clientes los agrupan por `entityType`. */
  records: z.array(paperSchema),
});
export type Papers = z.infer<typeof papersSchema>;

/**
 * Alta de un repostaje. Sin el coste completo: esta respuesta se guarda 30 días para repetirla
 * (`offline: true`). `expenseNotCreated`: por qué el coste no pasó a Gastos.
 */
export const refuelWrittenSchema = refuelSchema.extend({ warnings: withCost.warnings, expenseNotCreated: openEnum(COST_NOT_LINKED_REASONS).nullable() });
export type RefuelWritten = z.infer<typeof refuelWrittenSchema>;
