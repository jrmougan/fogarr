import type { EntityResolver } from "@/core/kernel";
import { findPetsByIds } from "./pets.repo";

// Resolutores de entidades: título y subtítulo para pintar una `EntityRef` (el `href`
// sale del descriptor). Aplican la visibilidad: lo que el miembro no ve, no se resuelve.
export const resolvePets: EntityResolver = async (ctx, ids) => {
  const rows = await findPetsByIds(ctx.db, ids);
  return rows.map((row) => ({ id: row.id, title: row.name, ...(row.breed ? { subtitle: row.breed } : {}) }));
};

/** TODO(pets): resolutor real de las entidades que aún no tienen modelo. */
export const resolveNothingYet: EntityResolver = async () => [];
