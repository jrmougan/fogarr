import type { EntityResolver } from "@/core/kernel";
import { findVehiclesByIds } from "./vehicles.repo";

// Resolutores de entidades: título y subtítulo para pintar una `EntityRef` (el `href`
// sale del descriptor). Aplican la visibilidad: lo que el miembro no ve, no se resuelve.
export const resolveVehicles: EntityResolver = async (ctx, ids) => {
  const rows = await findVehiclesByIds(ctx.db, ids);
  return rows.map((row) => ({ id: row.id, title: row.name, ...(row.plate ? { subtitle: row.plate } : {}) }));
};

/** TODO(vehicles): resolutor real de las entidades que aún no tienen modelo. */
export const resolveNothingYet: EntityResolver = async () => [];
