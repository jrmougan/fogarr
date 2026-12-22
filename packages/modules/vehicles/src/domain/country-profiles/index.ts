import { spainProfile } from "./es";
import { genericProfile } from "./generic";
import type { CountryProfile } from "./types";

export type { CountryProfile, InspectionSuggestionInput } from "./types";

export const COUNTRY_PROFILES = ["ES", "GENERIC"] as const;
export type CountryProfileKey = (typeof COUNTRY_PROFILES)[number];

/** Con un perfil que este cliente no conoce, el genérico. */
export const countryProfile = (key: string): CountryProfile => (key === "ES" ? spainProfile : genericProfile);

const SPANISH_TIME_ZONES = new Set(["Europe/Madrid", "Atlantic/Canary", "Africa/Ceuta"]);
/** El de un hogar que no lo ha elegido (apartado 4.3). */
export const defaultCountryProfile = (timeZone: string): CountryProfileKey => (SPANISH_TIME_ZONES.has(timeZone) ? "ES" : "GENERIC");
