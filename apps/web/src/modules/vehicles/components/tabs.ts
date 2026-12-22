/** Pestañas de la ficha; van en la búsqueda de la URL (`?tab=`). */
export const VEHICLE_TABS = ["summary", "history", "maintenance", "costs", "papers"] as const;
export type VehicleTab = (typeof VEHICLE_TABS)[number];
