import { MODULE_IDS } from "./entity-ref";

// Reglas y límites de la agenda del hogar (docs/spec/01-nucleo.md, apartado 3.11; RF-NUC-100 a
// RF-NUC-105). La agenda es una vista agregada SIN tabla de eventos: recordatorios del núcleo
// más lo que aportan los `providers.calendar` de los módulos.

/** Fuentes por las que se filtra: `core` (recordatorios manuales y del núcleo) y cada módulo. */
export const CALENDAR_SOURCES = ["core", ...MODULE_IDS] as const;
export type CalendarSource = (typeof CALENDAR_SOURCES)[number];

/** Días que abarca como mucho una consulta `calendar.list` (de `from` a `to`, ambos incluidos). */
export const CALENDAR_MAX_RANGE_DAYS = 366;
/** Elementos que devuelve como mucho una consulta o un feed; el resto se corta (`truncated`). */
export const CALENDAR_MAX_ITEMS = 2_000;
/** Elementos que se aceptan como mucho de un proveedor en una consulta. */
export const CALENDAR_MAX_PROVIDER_ITEMS = 1_000;
/** Plazo de cada proveedor de un módulo (RF-NUC-104). */
export const CALENDAR_PROVIDER_TIMEOUT_MS = 2_000;

/** Ventana de un feed ICS respecto al día de la descarga (RF-NUC-105). */
export const CALENDAR_FEED_PAST_DAYS = 30;
export const CALENDAR_FEED_FUTURE_DAYS = 365;
/** Feeds vivos (sin revocar) por miembro y hogar. */
export const CALENDAR_FEED_MAX_PER_MEMBER = 10;
export const CALENDAR_FEED_NAME_MAX_LENGTH = 60;
/** Prefijo del token de un feed: `fgc_` + 256 bits en base64url (43 caracteres). */
export const CALENDAR_FEED_TOKEN_PREFIX = "fgc_";
/** El token tal como va en la URL: `fgc_<43>.ics`. */
export const CALENDAR_FEED_TOKEN_PATTERN = /^fgc_[A-Za-z0-9_-]{43}\.ics$/;

/** Por qué no se pudieron cargar los datos de un módulo (RF-NUC-104). */
export const CALENDAR_PROVIDER_ERRORS = ["TIMEOUT", "FAILED"] as const;
export type CalendarProviderError = (typeof CALENDAR_PROVIDER_ERRORS)[number];

/** De dónde viene un elemento de la agenda. */
export const CALENDAR_ENTRY_SOURCES = ["reminder", "module"] as const;
export type CalendarEntrySource = (typeof CALENDAR_ENTRY_SOURCES)[number];
