// API pública de `@/core/i18n`.
export { detectLocale, getLocale, LOCALE_STORAGE_KEY, storeLocale } from "./locale";
export {
  adoptUserLocale,
  chooseLocale,
  ensureMessages,
  initMessages,
  loadAppMessages,
  messageStore,
  type LocaleLoaders,
  type MessagesLoader,
} from "./messages";
export { I18nProvider } from "./provider";
