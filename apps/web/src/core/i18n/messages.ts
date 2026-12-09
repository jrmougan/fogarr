import { DEFAULT_LOCALE, isLocale, mergeMessages, type Locale, type MessageTree } from "@fogarr/core/i18n";
import { setLocale, storeLocale } from "./locale";

/** Cargador de un fichero de mensajes: `() => import("…/es.json")`. */
export type MessagesLoader = () => Promise<{ default: MessageTree }>;
/** Textos de un propietario (el núcleo o un módulo) por idioma. */
export type LocaleLoaders = Record<Locale, MessagesLoader>;

const CORE_MESSAGES: LocaleLoaders = {
  es: () => import("@fogarr/core/i18n/messages/es.json"),
  gl: () => import("@fogarr/core/i18n/messages/gl.json"),
  en: () => import("@fogarr/core/i18n/messages/en.json"),
};

/**
 * Mensajes de un propietario en un idioma. Cada fichero es un fragmento aparte del
 * empaquetado. Las claves que falten en `gl` o `en` recurren a `es` (la fuente de verdad).
 */
async function loadOwner(loaders: LocaleLoaders, locale: Locale): Promise<MessageTree> {
  const [base, localized] = await Promise.all([
    loaders[DEFAULT_LOCALE](),
    locale === DEFAULT_LOCALE ? null : loaders[locale](),
  ]);
  return localized ? mergeMessages(base.default, localized.default) : base.default;
}

/** Mensajes del núcleo y de los propietarios indicados para un idioma, ya fusionados. */
export async function loadAppMessages(locale: Locale, owners: readonly LocaleLoaders[]): Promise<MessageTree> {
  return mergeMessages(...(await Promise.all([CORE_MESSAGES, ...owners].map((owner) => loadOwner(owner, locale)))));
}

// ---------------------------------------------------------------- Almacén de mensajes
// Carga bajo demanda (04-convenciones.md, apartado 6): al arrancar, solo el núcleo en el
// idioma activo; al abrir un hogar, los textos de sus módulos activos. El proveedor de
// i18n se suscribe a este almacén y repinta cuando llegan fragmentos nuevos.

export interface MessagesSnapshot {
  locale: Locale;
  messages: MessageTree;
}

let snapshot: MessagesSnapshot = { locale: DEFAULT_LOCALE, messages: {} };
let loaded = new Set<LocaleLoaders>();
const listeners = new Set<() => void>();

function publish(next: MessagesSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

export const messageStore = {
  get: (): MessagesSnapshot => snapshot,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/**
 * Fija el idioma y carga los textos del núcleo (y vuelve a cargar los de los módulos que
 * ya estaban cargados: así cambiar de idioma no necesita recargar la página).
 */
export async function initMessages(locale: Locale): Promise<void> {
  const owners = [...loaded];
  const messages = await loadAppMessages(locale, owners);
  setLocale(locale);
  loaded = new Set(owners);
  publish({ locale, messages });
}

/**
 * El usuario elige un idioma (selector de `/login` o de su perfil): se recuerda en este
 * navegador y la interfaz cambia sin recargar la página (RF-NUC-12).
 */
export async function chooseLocale(locale: Locale): Promise<void> {
  storeLocale(locale);
  if (snapshot.locale !== locale) await initMessages(locale);
}

/**
 * Con sesión manda el idioma de la cuenta (`User.locale`), por delante de lo guardado en el
 * navegador. Un valor vacío o que no es un idioma de fogarr no cambia nada.
 */
export async function adoptUserLocale(value: string | null | undefined): Promise<void> {
  if (!value || !isLocale(value) || snapshot.locale === value) return;
  await initMessages(value);
}

/** Carga los textos de los módulos que aún no estén cargados en el idioma activo. */
export async function ensureMessages(owners: readonly LocaleLoaders[]): Promise<void> {
  const missing = owners.filter((owner) => !loaded.has(owner));
  if (missing.length === 0) return;
  const { locale } = snapshot;
  const trees = await Promise.all(missing.map((owner) => loadOwner(owner, locale)));
  // Otro idioma pudo fijarse mientras se descargaban: esos fragmentos ya no sirven.
  if (snapshot.locale !== locale) return ensureMessages(owners);
  for (const owner of missing) loaded.add(owner);
  publish({ locale, messages: mergeMessages(snapshot.messages, ...trees) });
}
