// Primero: `Intl.PluralRules` para Hermes, antes de que nada formatee un mensaje.
import "./intl-polyfills";
import { useMemo, type ReactNode } from "react";
import { getCalendars, getLocales } from "expo-localization";
import { IntlProvider } from "use-intl";
import { DEFAULT_LOCALE, resolveLocale, TRANSLATED_LOCALES } from "@fogarr/core/i18n";
import { buildMessages, type ModuleMessages } from "./messages";

/**
 * i18n de la aplicación con `use-intl` (el mismo motor ICU que la web y el servidor) y
 * los mismos mensajes de los paquetes compartidos. El idioma del dispositivo solo se adopta
 * si está traducido por completo (`TRANSLATED_LOCALES`); si no, español.
 * TODO(mobile/i18n): preferencia de idioma del usuario (ajustes) por delante del idioma del sistema.
 */
export function I18nProvider({ children, moduleMessages }: { children: ReactNode; moduleMessages: ModuleMessages }) {
  const locale = useMemo(() => resolveLocale(getLocales().map((item) => item.languageTag), DEFAULT_LOCALE, TRANSLATED_LOCALES), []);
  const messages = useMemo(() => buildMessages(locale, moduleMessages), [locale, moduleMessages]);
  // Los instantes (creado, próximo reintento, avisos) se muestran en la hora del dispositivo,
  // como la web con la del navegador; con "UTC" salían desplazados.
  const timeZone = useMemo(() => deviceTimeZone(), []);
  return (
    <IntlProvider locale={locale} messages={messages} timeZone={timeZone}>
      {children}
    </IntlProvider>
  );
}

/** Zona horaria IANA del dispositivo; "UTC" solo si el sistema no la da. */
export function deviceTimeZone(): string {
  return getCalendars()[0]?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
}
