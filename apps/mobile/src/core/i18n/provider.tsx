// Primero: `Intl.PluralRules` para Hermes, antes de que nada formatee un mensaje.
import "./intl-polyfills";
import { useMemo, type ReactNode } from "react";
import { getLocales } from "expo-localization";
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
  return (
    <IntlProvider locale={locale} messages={messages} timeZone="UTC">
      {children}
    </IntlProvider>
  );
}
