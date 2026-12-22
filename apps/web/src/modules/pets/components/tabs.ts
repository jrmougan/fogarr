/** Pestañas de la ficha; van en la búsqueda de la URL (`?tab=`). */
export const PET_TABS = ["summary", "health", "care", "papers", "costs"] as const;
export type PetTab = (typeof PET_TABS)[number];
