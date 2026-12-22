// Parámetros de la URL de «Hoy», las rutinas y la medicación: lo que no vale se ignora, para que un enlace
// antiguo o mal copiado abra la pantalla en lugar de fallar.

type Raw = Record<string, unknown>;

const text = (raw: Raw, key: string): string | undefined => {
  const value = raw[key];
  return typeof value === "string" && value.trim() !== "" && value.length <= 100 ? value : undefined;
};

export interface HomeSearch {
  /** Rutina que se destaca en «Hoy»: a donde lleva su aviso. */
  careTask?: string;
  /** «Anteriores»: las mascotas que ya no están. */
  former?: true;
}
export function parseHomeSearch(raw: Raw): HomeSearch {
  const careTask = text(raw, "careTask");
  return { ...(careTask ? { careTask } : {}), ...(raw["former"] === true || raw["former"] === 1 || raw["former"] === "1" ? { former: true as const } : {}) };
}

/** Para qué mascota es lo que se crea y, en una medicación, en qué visita se recetó. */
export interface NewForPetSearch {
  pet?: string;
  visit?: string;
}
export function parseNewForPetSearch(raw: Raw): NewForPetSearch {
  const pet = text(raw, "pet");
  const visit = text(raw, "visit");
  return { ...(pet ? { pet } : {}), ...(visit ? { visit } : {}) };
}
