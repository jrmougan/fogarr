/** Catálogo de especies (RF-MAS-02): claves estables, con el nombre en `pets.species.<clave>`. */
export const PET_SPECIES = ["dog", "cat", "rabbit", "ferret", "rodent", "bird", "fish", "reptile", "horse", "other"] as const;
export type PetSpecies = (typeof PET_SPECIES)[number];

export const isPetSpecies = (key: string): key is PetSpecies => (PET_SPECIES as readonly string[]).includes(key);
