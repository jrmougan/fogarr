import { useSyncExternalStore, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { messageStore } from "./messages";

/**
 * i18n de la web con `use-intl`: el mismo motor ICU y los mismos mensajes que la
 * aplicación y el servidor. Lee el almacén de mensajes, que crece bajo demanda.
 */
export function I18nProvider({ children }: { children: ReactNode }) {
  const { locale, messages } = useSyncExternalStore(messageStore.subscribe, messageStore.get);
  return (
    <IntlProvider
      locale={locale}
      messages={messages}
      timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone}
      // Una clave que falta no rompe la pantalla: se muestra la clave.
      onError={() => {}}
      getMessageFallback={({ namespace, key }) => (namespace ? `${namespace}.${key}` : key)}
    >
      {children}
    </IntlProvider>
  );
}
