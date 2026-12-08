import { resolveLocale, type Locale } from "@fogarr/core/i18n";

/** Idiomas de una cabecera `Accept-Language`, por orden de preferencia. */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];
  return header
    .split(",")
    .map((part) => {
      const [tag = "", ...params] = part.trim().split(";");
      const quality = params.find((param) => param.trim().startsWith("q="));
      return { tag: tag.trim(), q: quality ? Number(quality.split("=")[1]) : 1 };
    })
    .filter((item) => item.tag.length > 0 && !Number.isNaN(item.q))
    .sort((a, b) => b.q - a.q)
    .map((item) => item.tag);
}

/**
 * Idioma de los textos que compone el servidor (04-convenciones.md, apartado 6):
 * preferencia del usuario (`User.locale`) → `Accept-Language` de la petición (los dos
 * clientes la envían con el idioma ya resuelto) → idioma por defecto de la instancia.
 * El servidor no lee cookies de idioma: esa preferencia vive en cada cliente.
 */
export function pickLocale(input: {
  userLocale?: string | null | undefined;
  acceptLanguage?: string | null | undefined;
  fallback: Locale;
}): Locale {
  return resolveLocale([input.userLocale, ...parseAcceptLanguage(input.acceptLanguage)], input.fallback);
}
