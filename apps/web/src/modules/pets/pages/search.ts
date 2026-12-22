import { isPlainDate } from "@fogarr/core/lib/dates";
import { PET_TABS, type PetTab } from "../components/tabs";

// Parámetros de la URL de la ficha y la salud: lo que no vale se ignora, para que un enlace antiguo o
// mal copiado abra la pantalla en lugar de fallar.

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

export interface PetSearch {
  tab?: PetTab;
  /** Pauta y registro de los enlaces del servidor: se abren en su pantalla; en «Costes», el servicio destacado. */
  carePlan?: string;
  record?: string;
  /** Aviso de guardado y, si el coste no llegó a Gastos, por qué. */
  saved?: true;
  reason?: string;
}
export const parsePetSearch = (raw: Raw): PetSearch => compact({ tab: oneOf(raw, "tab", PET_TABS), carePlan: text(raw, "carePlan"), record: text(raw, "record"), saved: flag(raw, "saved"), reason: text(raw, "reason") });

export interface InsuranceSearch {
  /** Póliza abierta y, dentro, el pago destacado. */
  policy?: string;
  record?: string;
}
export const parseInsuranceSearch = (raw: Raw): InsuranceSearch => compact({ policy: text(raw, "policy"), record: text(raw, "record") });

/** La pauta que se cumple y la visita en la que se hizo. */
export interface NewRecordSearch {
  plan?: string;
  visit?: string;
}
export const parseNewRecordSearch = (raw: Raw): NewRecordSearch => compact({ plan: text(raw, "plan"), visit: text(raw, "visit") });

export interface NewVisitSearch {
  pet?: string;
  /** Ya hecha; si no, se programa. */
  done?: true;
  plan?: string;
  date?: string;
  /** Seguimiento de otra visita. */
  followUp?: true;
}
export function parseNewVisitSearch(raw: Raw): NewVisitSearch {
  const date = text(raw, "date");
  return compact({ pet: text(raw, "pet"), done: flag(raw, "done"), plan: text(raw, "plan"), date: date && isPlainDate(date) ? date : undefined, followUp: flag(raw, "followUp") });
}
