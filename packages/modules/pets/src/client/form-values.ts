// Piezas comunes de los formularios de «Mascotas»: sin interfaz.

/** Texto opcional: vacío es `null`. */
export const textOrNull = (text: string): string | null => text.trim() || null;

/** Lo que cambia respecto a lo guardado; vacío, no hay nada que enviar. */
export const changedValues = <T extends object>(values: T, saved: T): Partial<T> =>
  Object.fromEntries(Object.entries(values).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(saved[key as keyof T]))) as Partial<T>;

/** Lo que tiene valor: en un alta, lo vacío no viaja. */
export const presentValues = <T extends object>(values: T): { [K in keyof T]?: NonNullable<T[K]> } =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0))) as { [K in keyof T]?: NonNullable<T[K]> };
