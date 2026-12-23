import { z } from "zod";
import { costSchema } from "@fogarr/core/contract";
import { serviceRecordSchema, supplyPurchaseSchema, vetVisitSchema } from "../domain/types";

// Esquemas de «Mascotas» que llevan dentro uno del contrato del núcleo: `domain/` no puede
// importarlo. El resto está en `domain/types.ts`.

/** Una visita con su coste completo (`<CostBadge>`); `null` sin coste o sin `pets.cost.read`. */
export const vetVisitDetailSchema = vetVisitSchema.extend({
  cost: costSchema.nullable(),
  /** Lo que se registró en ella (RF-MAS-51 b). */
  records: z.array(z.object({ kind: z.string(), id: z.string(), title: z.string(), date: z.string(), path: z.string() })),
});
export type VetVisitDetail = z.infer<typeof vetVisitDetailSchema>;

export const supplyPurchaseDetailSchema = supplyPurchaseSchema.extend({ cost: costSchema.nullable() });
export type SupplyPurchaseDetail = z.infer<typeof supplyPurchaseDetailSchema>;
export const serviceRecordDetailSchema = serviceRecordSchema.extend({ cost: costSchema.nullable() });
export type ServiceRecordDetail = z.infer<typeof serviceRecordDetailSchema>;
