import type { Locale } from "@fogarr/core/i18n";

/** Monedas habituales, por si el navegador no sabe enumerarlas (`Intl.supportedValuesOf`). */
export const FALLBACK_CURRENCIES = ["EUR", "USD", "GBP", "CHF", "MXN", "ARS", "COP", "CLP", "BRL"];

export function supportedValues(kind: "timeZone" | "currency", fallback: readonly string[]): string[] {
  try {
    const values = Intl.supportedValuesOf(kind);
    return values.length > 0 ? values : [...fallback];
  } catch {
    return [...fallback];
  }
}

/** Zonas horarias para un desplegable: las del navegador, con `UTC` y la actual siempre presentes. */
export function timeZoneOptions(current?: string): Array<{ value: string; label: string }> {
  const zones = [...new Set(["UTC", ...supportedValues("timeZone", ["UTC"]), ...(current ? [current] : [])])];
  return zones.map((zone) => ({ value: zone, label: zone.replaceAll("_", " ") }));
}

export function browserTimeZone(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Nombre de un idioma en ese mismo idioma («galego», «English»). */
export function localeName(locale: Locale): string {
  try {
    return new Intl.DisplayNames([locale], { type: "language" }).of(locale) ?? locale;
  } catch {
    return locale;
  }
}
