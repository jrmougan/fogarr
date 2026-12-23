// Reglas de la búsqueda en el hogar (docs/spec/01-nucleo.md, RF-NUC-120 y RF-NUC-121), comunes al
// servidor y a los clientes.

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 100;
/** Resultados por grupo si no se pide otra cosa. */
export const SEARCH_GROUP_ITEMS = 5;
export const SEARCH_MAX_GROUP_ITEMS = 20;
/** Lo que se espera a cada proveedor. */
export const SEARCH_PROVIDER_TIMEOUT_MS = 800;
/** Lo que espera el cliente desde la última tecla. */
export const SEARCH_DEBOUNCE_MS = 250;

export const SEARCH_PROVIDER_ERRORS = ["TIMEOUT", "FAILED"] as const;
export type SearchProviderError = (typeof SEARCH_PROVIDER_ERRORS)[number];
