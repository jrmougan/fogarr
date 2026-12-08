// API pública de `@/core/i18n`: el traductor del servidor (`use-intl/core`). Los mensajes
// viven en los paquetes compartidos (`@fogarr/core/i18n` y `@fogarr/module-<id>/i18n`).
export { parseAcceptLanguage, pickLocale } from "./locale";
export {
  createTranslatorFactory,
  loadMessages,
  lookupMessage,
  type Translate,
  type TranslatorFactory,
} from "./messages";
