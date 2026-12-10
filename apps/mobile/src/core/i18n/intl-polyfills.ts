// Lo que le falta a `Intl` en Hermes, el motor JavaScript de la aplicación.
//
// Hermes trae `Intl.NumberFormat`, `Intl.DateTimeFormat`, `Intl.Collator` y
// `Intl.getCanonicalLocales` (dinero, fechas y orden), pero NO `Intl.PluralRules`,
// `Intl.Locale`, `Intl.RelativeTimeFormat`, `Intl.ListFormat` ni `Intl.DisplayNames`, y no
// hay opción de compilación de Expo que los añada. Sin `Intl.PluralRules`, `use-intl` no
// formatea ningún mensaje ICU con `plural` (p. ej. `core.household.memberCount`): pinta la
// clave cruda y avisa con `FORMATTING_ERROR`.
//
// `polyfill.js` solo instala el suyo si el motor no tiene uno válido. Datos de los tres
// idiomas de fogarr (`LOCALES`). Sin `Intl.Locale`, el polyfill solo resuelve idiomas cuyos
// datos estén cargados: la aplicación le pasa siempre uno de esos tres (`resolveLocale`).
// Si un día se usan `format.relativeTime`, `format.list` o `Intl.Locale`, hará falta su
// polyfill aquí (hoy la aplicación no los usa).
//
// Se importa lo primero del proveedor de i18n (`provider.tsx`), antes de `use-intl`.
import "@formatjs/intl-pluralrules/polyfill.js";
import "@formatjs/intl-pluralrules/locale-data/es.js";
import "@formatjs/intl-pluralrules/locale-data/gl.js";
import "@formatjs/intl-pluralrules/locale-data/en.js";
