import { z } from "zod";

/** Paginación por cursor: `?cursor=&limit=` (máximo 100). Nunca `offset`. */
export const pageQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type PageQuery = z.infer<typeof pageQuerySchema>;

export const DEFAULT_PAGE_LIMIT = 50;

/** Una colección se devuelve como `{ items, nextCursor }`. */
export function pageOf<TItem extends z.ZodType>(item: TItem) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  });
}

export interface Page<TItem> {
  items: TItem[];
  nextCursor: string | null;
}
