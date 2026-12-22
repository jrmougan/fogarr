// Parámetros de la URL de los suministros: lo que no vale se ignora.

type Raw = Record<string, unknown>;
const text = (raw: Raw, key: string): string | undefined => {
  const value = raw[key];
  return typeof value === "string" && value.trim() !== "" && value.length <= 100 ? value : undefined;
};

export interface SuppliesSearch {
  /** El que se destaca: a donde llevan su aviso y sus compras. */
  supply?: string;
  /** Alta abierta y, si se sabe, para qué mascota. */
  add?: true;
  pet?: string;
}
export function parseSuppliesSearch(raw: Raw): SuppliesSearch {
  const supply = text(raw, "supply");
  const pet = text(raw, "pet");
  const add = raw["add"] === true || raw["add"] === 1 || raw["add"] === "1";
  return { ...(supply ? { supply } : {}), ...(add ? { add: true as const } : {}), ...(pet ? { pet } : {}) };
}
