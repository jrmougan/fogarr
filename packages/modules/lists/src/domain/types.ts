import { z } from "zod";
import { openEnum } from "@fogarr/core/lib/open-enum";

/** docs/spec/03-listas.md, apartado 4.1. */
export const LIST_TYPES = ["SHOPPING", "TODO", "PACKING", "WISHLIST", "GENERIC"] as const;
export type ListType = (typeof LIST_TYPES)[number];

export const LIST_VISIBILITIES = ["HOUSEHOLD", "RESTRICTED", "PRIVATE"] as const;
export type ListVisibility = (typeof LIST_VISIBILITIES)[number];

/** Resumen de una lista (el que pinta el índice `/lists`). */
export const listSummarySchema = z.object({
  id: z.string(),
  type: openEnum(LIST_TYPES),
  name: z.string(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  visibility: openEnum(LIST_VISIBILITIES),
  sortOrder: z.number().int(),
  archivedAt: z.string().nullable(),
  itemCount: z.number().int(),
  checkedCount: z.number().int(),
});
export type ListSummary = z.infer<typeof listSummarySchema>;

// TODO(lists): esquemas de elementos, secciones e instantánea de lista, y entradas de
// creación con `id` generado en el cliente (docs/spec/03-listas.md, apartados 4 y 5.2).
