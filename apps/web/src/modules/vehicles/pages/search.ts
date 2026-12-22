import { VEHICLE_TABS, type VehicleTab } from "../components/tabs";

// Parámetros de la URL de las pantallas de Vehículos: lo que no vale se ignora, para que un enlace
// antiguo o mal copiado abra la pantalla en lugar de fallar.

type Raw = Record<string, unknown>;

const text = (raw: Raw, key: string): string | undefined => {
  const value = raw[key];
  return typeof value === "string" && value.trim() !== "" && value.length <= 100 ? value : undefined;
};
const oneOf = <T extends string>(raw: Raw, key: string, values: readonly T[]): T | undefined => values.find((value) => value === raw[key]);
const flag = (raw: Raw, key: string): true | undefined => (raw[key] === true || raw[key] === 1 || raw[key] === "1" ? true : undefined);
/** Quita las claves sin valor: con `exactOptionalPropertyTypes`, ausente no es `undefined`. */
function compact<T extends object>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

export const GARAGE_VIEWS = ["mine", "archived"] as const;
export type GarageView = (typeof GARAGE_VIEWS)[number];
export interface GarageSearch {
  /** Quedarse en el garaje aunque solo haya un vehículo (RF-VEH-03 c). */
  garage?: true;
  view?: GarageView;
}
export const parseGarageSearch = (raw: Raw): GarageSearch => compact({ garage: flag(raw, "garage"), view: oneOf(raw, "view", GARAGE_VIEWS) });

export const parseVehicleSearch = (raw: Raw): { tab?: VehicleTab } => compact({ tab: oneOf(raw, "tab", VEHICLE_TABS) });

/** `new`: directo al formulario de lectura (RF-VEH-07c b). */
export const parseOdometerSearch = (raw: Raw): { new?: true } => compact({ new: flag(raw, "new") });

/** Lo que solo dice la respuesta del alta: el repostaje recién guardado, su aviso y por qué no hay gasto. */
export interface RefuelsSearch {
  saved?: string;
  jump?: true;
  reason?: string;
}
export const parseRefuelsSearch = (raw: Raw): RefuelsSearch => compact({ saved: text(raw, "saved"), jump: flag(raw, "jump"), reason: text(raw, "reason") });
