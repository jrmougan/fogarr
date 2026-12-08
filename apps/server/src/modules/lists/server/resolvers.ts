import type { EntityResolver } from "@/core/kernel";
import { findListsByIds } from "./lists.repo";

// Resolutores de entidades: título y subtítulo para pintar una `EntityRef` (el `href`
// sale del descriptor). Aplican la visibilidad: lo que el miembro no ve, no se resuelve.
export const resolveLists: EntityResolver = async (ctx, ids) => {
  const rows = await findListsByIds(ctx.db, ids);
  return rows.map((row) => ({ id: row.id, title: row.name }));
};

/** TODO(lists): resolutor real de las entidades que aún no tienen modelo. */
export const resolveNothingYet: EntityResolver = async () => [];
